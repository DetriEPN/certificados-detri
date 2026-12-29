// Worker de certificados DETRI.
//   POST /login   { clave }  -> { ok, token }     (contraseña compartida; devuelve sesión firmada)
//   GET  /fondo              -> fondo del certificado en base64 (con firma; requiere sesión)
//   POST /charla             -> guarda la charla y sus participantes (D1); devuelve quiénes ya recibieron
//   GET  /charlas            -> lista de charlas con conteos de envío
//   GET  /charla/:id         -> detalle de una charla y sus participantes
//   DELETE /charla/:id       -> borra la charla y las personas que no queden en otra
//   GET  /cupo               -> correos enviados en las últimas 24 h y el límite
//   POST /charla/crear       -> crea una charla con hora de inicio y enlace de registro (token)
//   GET/POST /registro/:token-> PÚBLICO: datos de la charla y registro de un participante (hasta la hora de inicio)
//   POST /charla/:id/asistencia | /participante | /respaldo -> asistencia, alta manual y marca de respaldo
//   POST /enviar             -> envía UN correo con PDF por SMTP de Gmail y anota el resultado en D1
//
// Un correo por petición mantiene cada invocación dentro del límite de 10 ms de CPU;
// la cola de envío vive en el navegador.
//
// Secretos: APP_PASSWORD, SESSION_SECRET, GMAIL_USER, GMAIL_APP_PASSWORD
// Variable: ORIGEN (dominios permitidos por CORS, separados por comas)
// D1 (binding DB): esquema en schema.sql
// Variable opcional: CUPO_DIARIO (por defecto 500, el tope aproximado de Gmail por SMTP)
// El PDF de fondo (base64) se inserta en FONDO_B64 con armar.mjs; el repositorio solo guarda el marcador.
import { connect } from 'cloudflare:sockets';

const FONDO_B64 = '__FONDO_B64__';

const enc = new TextEncoder();
const dec = new TextDecoder();
const SESION_MS = 8 * 60 * 60 * 1000; // 8 horas
const MAX_FALLOS = 5;                 // intentos de contraseña por IP
const VENTANA_MS = 15 * 60 * 1000;    // y por esta ventana

// Limitador en memoria: por aislado, así que es un freno básico, no una garantía total.
const fallos = new Map();

export default {
  async fetch(req, env) {
    // ORIGEN admite varios dominios separados por comas; se responde solo el que hizo la petición.
    const permitidos = (env.ORIGEN || '').split(',').map((o) => o.trim()).filter(Boolean);
    const origen = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': permitidos.includes(origen) ? origen : (permitidos[0] || 'null'),
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Vary': 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const ruta = new URL(req.url).pathname;

    if (ruta === '/login' && req.method === 'POST') return login(req, env, cors);

    // Rutas públicas: solo con el token de una charla; no dan acceso a nada más.
    const pub = /^\/registro\/([A-Za-z0-9_-]{16,64})$/.exec(ruta);
    if (pub && req.method === 'GET') return infoRegistro(pub[1], env, cors);
    if (pub && req.method === 'POST') return registrar(pub[1], req, env, cors);

    if (!(await sesionValida(req, env))) return json({ ok: false, error: 'no_autorizado' }, 401, cors);

    if (ruta === '/fondo' && req.method === 'GET') {
      if (FONDO_B64.startsWith('__')) return json({ ok: false, error: 'fondo_no_configurado' }, 500, cors);
      return new Response(FONDO_B64, { headers: { ...cors, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
    }

    if (ruta === '/charla' && req.method === 'POST') return guardarCharla(req, env, cors);
    if (ruta === '/charla/crear' && req.method === 'POST') return crearCharla(req, env, cors);
    const ma = /^\/charla\/(\d+)\/(asistencia|participante|respaldo)$/.exec(ruta);
    if (ma && req.method === 'POST') {
      const id = Number(ma[1]);
      if (ma[2] === 'asistencia') return guardarAsistencia(id, req, env, cors);
      if (ma[2] === 'participante') return agregarParticipante(id, req, env, cors);
      return marcarRespaldo(id, env, cors);
    }
    if (ruta === '/cupo' && req.method === 'GET') return json({ ok: true, ...(await cupo(env)) }, 200, cors);
    if (ruta === '/charlas' && req.method === 'GET') return listarCharlas(env, cors);
    const m = /^\/charla\/(\d+)$/.exec(ruta);
    if (m && req.method === 'GET') return detalleCharla(Number(m[1]), env, cors);
    if (m && req.method === 'DELETE') return borrarCharla(Number(m[1]), env, cors, new URL(req.url).searchParams.get('forzar') === '1');

    if (ruta === '/enviar' && req.method === 'POST') {
      let d;
      try { d = await req.json(); } catch { return json({ ok: false, error: 'json' }, 400, cors); }
      d.para = String(d.para || '').trim().toLowerCase();
      if (!CORREO.test(d.para) || !d.pdfBase64) return json({ ok: false, error: 'datos_invalidos' }, 400, cors);
      if (d.prueba === true) {
        // Envío de prueba: no toca la base ni cuenta como envío de una charla.
        try { await enviarSmtp(env, d); return json({ ok: true }, 200, cors); }
        catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502, cors); }
      }
      if (!Number.isInteger(d.charlaId)) return json({ ok: false, error: 'datos_invalidos' }, 400, cors);
      const fila = await env.DB.prepare(
        `SELECT i.estado_envio, i.asistio FROM inscripciones i JOIN personas p ON p.id = i.persona_id
         WHERE i.charla_id = ? AND p.correo = ?`).bind(d.charlaId, d.para).first();
      if (!fila) return json({ ok: false, error: 'inscripcion_no_encontrada' }, 404, cors);
      if (!fila.asistio) return json({ ok: false, error: 'no_asistio' }, 403, cors); // solo reciben certificado los que asistieron
      if (fila.estado_envio === 'enviado') return json({ ok: true, yaEnviado: true }, 200, cors); // evita duplicados
      const c = await cupo(env);
      if (c.usados >= c.limite) return json({ ok: false, error: 'cupo_agotado', ...c }, 429, cors);
      try {
        await enviarSmtp(env, d);
        await anotar(env, d, 'enviado', null);
        // La fecha de emisión se fija en el primer envío: así los reenvíos y el respaldo salen idénticos.
        if (/^\d{2}\/\d{2}\/\d{4}$/.test(d.emision || '')) {
          await env.DB.prepare('UPDATE charlas SET fecha_emision = COALESCE(fecha_emision, ?) WHERE id = ?').bind(d.emision, d.charlaId).run();
        }
        return json({ ok: true }, 200, cors);
      } catch (e) {
        const msg = String(e.message || e).slice(0, 300);
        await anotar(env, d, 'error', msg);
        return json({ ok: false, error: msg }, 502, cors);
      }
    }
    return json({ ok: false, error: 'no_encontrado' }, 404, cors);
  },
};

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PARTICIPANTES = 500;

function anotar(env, d, estado, error) {
  return env.DB.prepare(
    `UPDATE inscripciones SET estado_envio = ?, ultimo_error = ?,
       enviado_en = CASE WHEN ? = 'enviado' THEN datetime('now') ELSE enviado_en END
     WHERE charla_id = ? AND persona_id = (SELECT id FROM personas WHERE correo = ?)`)
    .bind(estado, error, estado, d.charlaId, d.para).run();
}

// Guarda (o actualiza) la charla y sus participantes. Resubir el mismo Excel no duplica
// ni borra el estado de envío. Devuelve los correos que ya recibieron su certificado.
async function guardarCharla(req, env, cors) {
  let d;
  try { d = await req.json(); } catch { return json({ ok: false, error: 'json' }, 400, cors); }
  const titulo = String(d.titulo || '').trim();
  const fecha = String(d.fecha || '');
  const horas = Number(d.duracion);
  const lista = Array.isArray(d.participantes) ? d.participantes : [];
  if (!titulo || titulo.length > 300 || !/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !Number.isInteger(horas) || horas < 1) {
    return json({ ok: false, error: 'charla_invalida' }, 400, cors);
  }
  if (!lista.length || lista.length > MAX_PARTICIPANTES) return json({ ok: false, error: 'participantes_invalidos' }, 400, cors);
  const personas = [];
  for (const p of lista) {
    const correo = String(p.correo || '').trim().toLowerCase();
    if (!CORREO.test(correo)) return json({ ok: false, error: 'correo_invalido:' + correo }, 400, cors);
    personas.push({ correo, nombres: String(p.nombres || '').trim(), apellidos: String(p.apellidos || '').trim(), asistio: p.asistio ? 1 : 0 });
  }

  let id;
  const exacta = await env.DB.prepare('SELECT id FROM charlas WHERE titulo = ? AND fecha = ?').bind(titulo, fecha).first();
  if (exacta) {
    id = exacta.id;
    await env.DB.prepare('UPDATE charlas SET duracion_horas = ? WHERE id = ?').bind(horas, id).run();
  } else if (Number.isInteger(d.reemplazarId)) {
    // El usuario confirmó que es la misma charla con el título o la fecha corregidos: se conserva el historial de envíos.
    const r = await env.DB.prepare('UPDATE charlas SET titulo = ?, fecha = ?, duracion_horas = ? WHERE id = ?')
      .bind(titulo, fecha, horas, d.reemplazarId).run();
    if (!r.meta.changes) return json({ ok: false, error: 'charla_no_encontrada' }, 404, cors);
    id = d.reemplazarId;
  } else {
    if (!d.esNueva) {
      const { results } = await env.DB.prepare(
        `SELECT id, titulo, fecha FROM charlas WHERE fecha = ? OR lower(titulo) = lower(?) ORDER BY fecha DESC LIMIT 3`)
        .bind(fecha, titulo).all();
      if (results.length) return json({ ok: false, error: 'charla_parecida', parecidas: results }, 409, cors);
    }
    ({ id } = await env.DB.prepare('INSERT INTO charlas (titulo, fecha, duracion_horas) VALUES (?, ?, ?) RETURNING id')
      .bind(titulo, fecha, horas).first());
  }

  const lotes = [];
  for (let i = 0; i < personas.length; i += 40) {
    lotes.push(...personas.slice(i, i + 40).flatMap((p) => [
      env.DB.prepare(`INSERT INTO personas (correo, nombres, apellidos) VALUES (?, ?, ?)
        ON CONFLICT (correo) DO UPDATE SET nombres = excluded.nombres, apellidos = excluded.apellidos`)
        .bind(p.correo, p.nombres, p.apellidos),
      env.DB.prepare(`INSERT INTO inscripciones (charla_id, persona_id, asistio)
        SELECT ?, id, ? FROM personas WHERE correo = ?
        ON CONFLICT (charla_id, persona_id) DO UPDATE SET asistio = excluded.asistio`)
        .bind(id, p.asistio, p.correo),
    ]));
  }
  for (let i = 0; i < lotes.length; i += 80) await env.DB.batch(lotes.slice(i, i + 80));

  const { results } = await env.DB.prepare(
    `SELECT p.correo FROM inscripciones i JOIN personas p ON p.id = i.persona_id
     WHERE i.charla_id = ? AND i.estado_envio = 'enviado'`).bind(id).all();
  const { fecha_emision: emision } = await env.DB.prepare('SELECT fecha_emision FROM charlas WHERE id = ?').bind(id).first();
  return json({ ok: true, charlaId: id, emision, enviados: results.map((r) => r.correo) }, 200, cors);
}

async function listarCharlas(env, cors) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.titulo, c.fecha, c.duracion_horas AS duracion, c.hora_inicio AS hora, c.inicio_utc AS inicioUtc,
            c.lugar, c.ponente, c.token_registro AS token, c.respaldo_en AS respaldoEn,
            COUNT(i.persona_id) AS total,
            COALESCE(SUM(i.asistio), 0) AS asistentes,
            COALESCE(SUM(i.asistio = 1 AND i.estado_envio = 'enviado'), 0) AS enviados,
            COALESCE(SUM(i.asistio = 1 AND i.estado_envio = 'error'), 0) AS errores
     FROM charlas c LEFT JOIN inscripciones i ON i.charla_id = c.id
     GROUP BY c.id ORDER BY c.fecha DESC, c.id DESC LIMIT 200`).all();
  return json({ ok: true, charlas: results }, 200, cors);
}

async function detalleCharla(id, env, cors) {
  const charla = await env.DB.prepare(
    `SELECT id, titulo, fecha, duracion_horas AS duracion, hora_inicio AS hora, inicio_utc AS inicioUtc, lugar, ponente,
            token_registro AS token, fecha_emision AS emision, respaldo_en AS respaldoEn FROM charlas WHERE id = ?`).bind(id).first();
  if (!charla) return json({ ok: false, error: 'charla_no_encontrada' }, 404, cors);
  const { results } = await env.DB.prepare(
    `SELECT p.correo, p.nombres, p.apellidos, i.asistio, i.estado_envio AS estado, i.enviado_en AS enviadoEn, i.ultimo_error AS error,
            i.entidad, i.semestre, i.interes, i.origen, i.registrado_en AS registradoEn
     FROM inscripciones i JOIN personas p ON p.id = i.persona_id
     WHERE i.charla_id = ? ORDER BY p.apellidos, p.nombres`).bind(id).all();
  return json({ ok: true, charla, participantes: results }, 200, cors);
}

// Sin respaldo descargado el borrado se rechaza, salvo que se pida expresamente (?forzar=1).
async function borrarCharla(id, env, cors, forzar) {
  const existe = await env.DB.prepare('SELECT id, respaldo_en FROM charlas WHERE id = ?').bind(id).first();
  if (!existe) return json({ ok: false, error: 'charla_no_encontrada' }, 404, cors);
  if (!existe.respaldo_en && !forzar) return json({ ok: false, error: 'sin_respaldo' }, 409, cors);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM inscripciones WHERE charla_id = ?').bind(id),
    env.DB.prepare('DELETE FROM charlas WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM personas WHERE id NOT IN (SELECT persona_id FROM inscripciones)'),
  ]);
  return json({ ok: true }, 200, cors);
}

// Envíos de las últimas 24 h (ventana móvil, como Gmail). Solo cuenta lo enviado desde esta web.
async function cupo(env) {
  const { n } = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM inscripciones WHERE estado_envio = 'enviado' AND enviado_en >= datetime('now', '-1 day')`).first();
  const limite = Number(env.CUPO_DIARIO) > 0 ? Number(env.CUPO_DIARIO) : 500;
  return { usados: n, limite };
}

const ZONA = '-05:00'; // Ecuador continental: UTC-5 todo el año, sin horario de verano
const inicioUtc = (fecha, hora) => {
  const t = Date.parse(`${fecha}T${hora}:00${ZONA}`);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const recortar = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

async function crearCharla(req, env, cors) {
  let d;
  try { d = await req.json(); } catch { return json({ ok: false, error: 'json' }, 400, cors); }
  const titulo = recortar(d.titulo, 300);
  const fecha = String(d.fecha || '');
  const hora = String(d.hora || '');
  const minutos = Math.round(Number(d.duracion) * 60);
  const horas = minutos / 60;
  if (!titulo || !/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora) || !Number.isFinite(minutos) || minutos < 5 || minutos > 1440) {
    return json({ ok: false, error: 'charla_invalida' }, 400, cors);
  }
  const inicio = inicioUtc(fecha, hora);
  if (!inicio) return json({ ok: false, error: 'charla_invalida' }, 400, cors);
  if (await env.DB.prepare('SELECT id FROM charlas WHERE titulo = ? AND fecha = ?').bind(titulo, fecha).first()) {
    return json({ ok: false, error: 'charla_existente' }, 409, cors);
  }
  if (!d.esNueva) {
    const { results } = await env.DB.prepare(
      `SELECT id, titulo, fecha FROM charlas WHERE fecha = ? OR lower(titulo) = lower(?) ORDER BY fecha DESC LIMIT 3`).bind(fecha, titulo).all();
    if (results.length) return json({ ok: false, error: 'charla_parecida', parecidas: results }, 409, cors);
  }
  const token = b64url(crypto.getRandomValues(new Uint8Array(18))); // 144 bits: imposible de adivinar
  const { id } = await env.DB.prepare(
    `INSERT INTO charlas (titulo, fecha, duracion_horas, hora_inicio, inicio_utc, lugar, ponente, token_registro)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(titulo, fecha, horas, hora, inicio, recortar(d.lugar, 200), recortar(d.ponente, 200), token).first();
  return json({ ok: true, charlaId: id, token, inicioUtc: inicio }, 200, cors);
}

/* ---------- Registro público ---------- */
const SEMESTRES = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'Egresado/a', 'Posgrado', 'Otro'];
const REG_MAX = 20;                  // registros por IP
const REG_VENTANA_MS = 10 * 60 * 1000;
const registros = new Map();         // limitador en memoria, como el de la contraseña

async function infoRegistro(token, env, cors) {
  const c = await env.DB.prepare('SELECT titulo, fecha, hora_inicio, lugar, ponente, inicio_utc FROM charlas WHERE token_registro = ?').bind(token).first();
  if (!c) return json({ ok: false, error: 'enlace_invalido' }, 404, cors);
  return json({
    ok: true,
    charla: { titulo: c.titulo, fecha: c.fecha, hora: c.hora_inicio, lugar: c.lugar, ponente: c.ponente },
    abierto: Date.now() < Date.parse(c.inicio_utc),
  }, 200, cors);
}

async function registrar(token, req, env, cors) {
  const ip = req.headers.get('CF-Connecting-IP') || 'desconocida';
  const ahora = Date.now();
  if (registros.size > 2000) for (const [k, v] of registros) if (ahora - v.desde > REG_VENTANA_MS) registros.delete(k);
  const r = registros.get(ip);
  const reg = r && ahora - r.desde < REG_VENTANA_MS ? r : { desde: ahora, n: 0 };
  if (reg.n >= REG_MAX) return json({ ok: false, error: 'demasiados_intentos' }, 429, cors);
  registros.set(ip, { desde: reg.desde, n: reg.n + 1 });

  let d;
  try { d = await req.json(); } catch { return json({ ok: false, error: 'json' }, 400, cors); }
  if (d.web) return json({ ok: true }, 200, cors); // campo trampa: un humano no lo ve ni lo llena

  const c = await env.DB.prepare('SELECT id, inicio_utc FROM charlas WHERE token_registro = ?').bind(token).first();
  if (!c) return json({ ok: false, error: 'enlace_invalido' }, 404, cors);
  // El cierre lo decide el servidor: no se confía en lo que muestre la página.
  if (!(ahora < Date.parse(c.inicio_utc))) return json({ ok: false, error: 'registro_cerrado' }, 403, cors);

  const nombre1 = recortar(d.nombre1, 60), nombre2 = recortar(d.nombre2, 60);
  const apellido1 = recortar(d.apellido1, 60), apellido2 = recortar(d.apellido2, 60);
  const correo = recortar(d.correo, 150).toLowerCase();
  const entidad = recortar(d.entidad, 120), interes = recortar(d.interes, 500);
  const semestre = String(d.semestre || '');
  if (d.consentimiento !== true) return json({ ok: false, error: 'falta_consentimiento' }, 400, cors);
  if (!nombre1 || !apellido1 || !CORREO.test(correo) || !entidad || !SEMESTRES.includes(semestre) || !interes) {
    return json({ ok: false, error: 'datos_invalidos' }, 400, cors);
  }
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM inscripciones WHERE charla_id = ?').bind(c.id).first();
  if (n >= MAX_PARTICIPANTES) return json({ ok: false, error: 'registro_lleno' }, 409, cors);

  await env.DB.batch([
    // Si la persona ya existe NO se tocan sus nombres: así nadie puede cambiar el nombre de otro certificado.
    env.DB.prepare('INSERT INTO personas (correo, nombres, apellidos) VALUES (?, ?, ?) ON CONFLICT (correo) DO NOTHING')
      .bind(correo, [nombre1, nombre2].filter(Boolean).join(' '), [apellido1, apellido2].filter(Boolean).join(' ')),
    // Registrarse otra vez actualiza los datos del formulario, pero nunca la asistencia ni el estado del envío.
    env.DB.prepare(`INSERT INTO inscripciones (charla_id, persona_id, asistio, origen, entidad, semestre, interes, registrado_en)
        SELECT ?, id, 0, 'registro', ?, ?, ?, datetime('now') FROM personas WHERE correo = ?
        ON CONFLICT (charla_id, persona_id) DO UPDATE SET entidad = excluded.entidad, semestre = excluded.semestre,
          interes = excluded.interes, registrado_en = excluded.registrado_en`)
      .bind(c.id, entidad, semestre, interes, correo),
  ]);
  return json({ ok: true }, 200, cors);
}

/* ---------- Asistencia (solo administrador, una vez finalizada la charla) ---------- */
async function charlaFinalizada(id, env) {
  const c = await env.DB.prepare('SELECT inicio_utc, duracion_horas FROM charlas WHERE id = ?').bind(id).first();
  if (!c) return { error: 'charla_no_encontrada', status: 404 };
  // Desde 30 min antes del final (a veces la charla termina antes), pero nunca antes del inicio.
  const inicio = Date.parse(c.inicio_utc);
  const apertura = Math.max(inicio, inicio + c.duracion_horas * 3600000 - 30 * 60000);
  if (c.inicio_utc && Date.now() < apertura) {
    return { error: 'charla_no_finalizada', status: 409 };
  }
  return {};
}

async function guardarAsistencia(id, req, env, cors) {
  const f = await charlaFinalizada(id, env);
  if (f.error) return json({ ok: false, error: f.error }, f.status, cors);
  let d;
  try { d = await req.json(); } catch { return json({ ok: false, error: 'json' }, 400, cors); }
  const cambios = Array.isArray(d.cambios) ? d.cambios.slice(0, MAX_PARTICIPANTES) : [];
  const sentencias = cambios.map((x) => env.DB.prepare(
    `UPDATE inscripciones SET asistio = ? WHERE charla_id = ? AND estado_envio != 'enviado'
       AND persona_id = (SELECT id FROM personas WHERE correo = ?)`)
    .bind(x.asistio ? 1 : 0, id, String(x.correo || '').toLowerCase()));
  for (let i = 0; i < sentencias.length; i += 80) await env.DB.batch(sentencias.slice(i, i + 80));
  return json({ ok: true, actualizados: sentencias.length }, 200, cors);
}

// Para quien asistió pero no se registró: alta manual del administrador.
async function agregarParticipante(id, req, env, cors) {
  const f = await charlaFinalizada(id, env);
  if (f.error) return json({ ok: false, error: f.error }, f.status, cors);
  let d;
  try { d = await req.json(); } catch { return json({ ok: false, error: 'json' }, 400, cors); }
  const correo = recortar(d.correo, 150).toLowerCase();
  const nombres = recortar(d.nombres, 120), apellidos = recortar(d.apellidos, 120);
  if (!nombres || !apellidos || !CORREO.test(correo)) return json({ ok: false, error: 'datos_invalidos' }, 400, cors);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO personas (correo, nombres, apellidos) VALUES (?, ?, ?)
      ON CONFLICT (correo) DO UPDATE SET nombres = excluded.nombres, apellidos = excluded.apellidos`).bind(correo, nombres, apellidos),
    env.DB.prepare(`INSERT INTO inscripciones (charla_id, persona_id, asistio, origen, entidad, semestre)
        SELECT ?, id, 1, 'manual', ?, ? FROM personas WHERE correo = ?
        ON CONFLICT (charla_id, persona_id) DO UPDATE SET asistio = 1`)
      .bind(id, recortar(d.entidad, 120), recortar(d.semestre, 20), correo),
  ]);
  return json({ ok: true }, 200, cors);
}

async function marcarRespaldo(id, env, cors) {
  const { n, pendientes } = await env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(estado_envio != 'enviado'), 0) AS pendientes
     FROM inscripciones WHERE charla_id = ? AND asistio = 1`).bind(id).first();
  if (!n || pendientes) return json({ ok: false, error: 'envios_pendientes' }, 409, cors);
  await env.DB.prepare(`UPDATE charlas SET respaldo_en = datetime('now') WHERE id = ?`).bind(id).run();
  return json({ ok: true }, 200, cors);
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}

function iguales(a, b) {
  if (!b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/* ---------- Sesión firmada (HMAC-SHA256) ---------- */
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function firmar(texto, secreto) {
  const clave = await crypto.subtle.importKey('raw', enc.encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', clave, enc.encode(texto)));
}

async function login(req, env, cors) {
  const ip = req.headers.get('CF-Connecting-IP') || 'desconocida';
  const ahora = Date.now();
  const reg = fallos.get(ip);
  if (reg && ahora - reg.desde < VENTANA_MS && reg.n >= MAX_FALLOS) {
    return json({ ok: false, error: 'demasiados_intentos' }, 429, cors);
  }
  let d;
  try { d = await req.json(); } catch { return json({ ok: false, error: 'json' }, 400, cors); }
  if (!iguales(String(d.clave || ''), env.APP_PASSWORD || '')) {
    const nuevo = reg && ahora - reg.desde < VENTANA_MS ? { desde: reg.desde, n: reg.n + 1 } : { desde: ahora, n: 1 };
    fallos.set(ip, nuevo);
    return json({ ok: false, error: 'clave_incorrecta' }, 401, cors);
  }
  fallos.delete(ip);
  const carga = b64url(enc.encode(JSON.stringify({ exp: ahora + SESION_MS })));
  return json({ ok: true, token: `${carga}.${await firmar(carga, env.SESSION_SECRET)}` }, 200, cors);
}

async function sesionValida(req, env) {
  const m = /^Bearer (.+)$/.exec(req.headers.get('Authorization') || '');
  if (!m || !env.SESSION_SECRET) return false;
  const [carga, firma] = m[1].split('.');
  if (!carga || !firma || !iguales(firma, await firmar(carga, env.SESSION_SECRET))) return false;
  try {
    const { exp } = JSON.parse(dec.decode(Uint8Array.from(atob(carga.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
    return Date.now() < exp;
  } catch { return false; }
}

/* ---------- SMTP ---------- */
const b64 = (s) => btoa(String.fromCharCode(...enc.encode(s)));
const trozos = (s) => s.replace(/(.{76})/g, '$1\r\n');

function construirMensaje(env, d) {
  const lim = '=_detri_' + crypto.randomUUID();
  const nombre = (d.nombreArchivo || 'certificado.pdf').replace(/[^\w.\- ]/g, '_');
  return [
    `From: =?UTF-8?B?${b64('Comisión de Vinculación DETRI - EPN')}?= <${env.GMAIL_USER}>`,
    `To: ${d.para}`,
    `Subject: =?UTF-8?B?${b64(d.asunto || 'Certificado')}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${lim}"`,
    '',
    `--${lim}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    trozos(b64(d.texto || '')),
    `--${lim}`,
    `Content-Type: application/pdf; name="${nombre}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${nombre}"`,
    '',
    trozos(d.pdfBase64.replace(/\s/g, '')),
    `--${lim}--`,
    '',
  ].join('\r\n');
}

async function enviarSmtp(env, d) {
  const socket = connect({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on' });
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let buf = '';

  // Lee hasta tener la respuesta completa (última línea "NNN texto", sin guion).
  async function leer(esperado) {
    for (;;) {
      const lineas = buf.split('\r\n');
      if (lineas.length > 1) {
        const ult = lineas[lineas.length - 2];
        if (/^\d{3} /.test(ult)) {
          buf = '';
          if (!ult.startsWith(esperado)) throw new Error('smtp: ' + ult);
          return;
        }
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('smtp: conexion cerrada');
      buf += dec.decode(value);
    }
  }
  const cmd = async (linea, esperado) => { await writer.write(enc.encode(linea + '\r\n')); await leer(esperado); };

  try {
    await leer('220');
    await cmd('EHLO detri.local', '250');
    await cmd('AUTH PLAIN ' + btoa(`\0${env.GMAIL_USER}\0${env.GMAIL_APP_PASSWORD}`), '235');
    await cmd(`MAIL FROM:<${env.GMAIL_USER}>`, '250');
    await cmd(`RCPT TO:<${d.para}>`, '250');
    await cmd('DATA', '354');
    await writer.write(enc.encode(construirMensaje(env, d) + '\r\n.\r\n'));
    await leer('250');
    await cmd('QUIT', '221').catch(() => {});
  } finally {
    try { await socket.close(); } catch {}
  }
}
