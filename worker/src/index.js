// Worker de certificados DETRI.
//   POST /login   { clave }  -> { ok, token }     (contraseña compartida; devuelve sesión firmada)
//   GET  /fondo              -> fondo del certificado en base64 (con firma; requiere sesión)
//   POST /charla             -> guarda la charla y sus participantes (D1); devuelve quiénes ya recibieron
//   GET  /charlas            -> lista de charlas con conteos de envío
//   GET  /charla/:id         -> detalle de una charla y sus participantes
//   DELETE /charla/:id       -> borra la charla y las personas que no queden en otra
//   GET  /cupo               -> correos enviados en las últimas 24 h y el límite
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

    if (!(await sesionValida(req, env))) return json({ ok: false, error: 'no_autorizado' }, 401, cors);

    if (ruta === '/fondo' && req.method === 'GET') {
      if (FONDO_B64.startsWith('__')) return json({ ok: false, error: 'fondo_no_configurado' }, 500, cors);
      return new Response(FONDO_B64, { headers: { ...cors, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
    }

    if (ruta === '/charla' && req.method === 'POST') return guardarCharla(req, env, cors);
    if (ruta === '/cupo' && req.method === 'GET') return json({ ok: true, ...(await cupo(env)) }, 200, cors);
    if (ruta === '/charlas' && req.method === 'GET') return listarCharlas(env, cors);
    const m = /^\/charla\/(\d+)$/.exec(ruta);
    if (m && req.method === 'GET') return detalleCharla(Number(m[1]), env, cors);
    if (m && req.method === 'DELETE') return borrarCharla(Number(m[1]), env, cors);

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
        `SELECT i.estado_envio FROM inscripciones i JOIN personas p ON p.id = i.persona_id
         WHERE i.charla_id = ? AND p.correo = ?`).bind(d.charlaId, d.para).first();
      if (!fila) return json({ ok: false, error: 'inscripcion_no_encontrada' }, 404, cors);
      if (fila.estado_envio === 'enviado') return json({ ok: true, yaEnviado: true }, 200, cors); // evita duplicados
      const c = await cupo(env);
      if (c.usados >= c.limite) return json({ ok: false, error: 'cupo_agotado', ...c }, 429, cors);
      try {
        await enviarSmtp(env, d);
        await anotar(env, d, 'enviado', null);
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
  return json({ ok: true, charlaId: id, enviados: results.map((r) => r.correo) }, 200, cors);
}

async function listarCharlas(env, cors) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.titulo, c.fecha, c.duracion_horas AS duracion,
            COUNT(i.persona_id) AS total,
            COALESCE(SUM(i.asistio), 0) AS asistentes,
            COALESCE(SUM(i.asistio = 1 AND i.estado_envio = 'enviado'), 0) AS enviados,
            COALESCE(SUM(i.asistio = 1 AND i.estado_envio = 'error'), 0) AS errores
     FROM charlas c LEFT JOIN inscripciones i ON i.charla_id = c.id
     GROUP BY c.id ORDER BY c.fecha DESC, c.id DESC LIMIT 200`).all();
  return json({ ok: true, charlas: results }, 200, cors);
}

async function detalleCharla(id, env, cors) {
  const charla = await env.DB.prepare('SELECT id, titulo, fecha, duracion_horas AS duracion FROM charlas WHERE id = ?').bind(id).first();
  if (!charla) return json({ ok: false, error: 'charla_no_encontrada' }, 404, cors);
  const { results } = await env.DB.prepare(
    `SELECT p.correo, p.nombres, p.apellidos, i.asistio, i.estado_envio AS estado, i.enviado_en AS enviadoEn, i.ultimo_error AS error
     FROM inscripciones i JOIN personas p ON p.id = i.persona_id
     WHERE i.charla_id = ? ORDER BY p.apellidos, p.nombres`).bind(id).all();
  return json({ ok: true, charla, participantes: results }, 200, cors);
}

async function borrarCharla(id, env, cors) {
  const existe = await env.DB.prepare('SELECT id FROM charlas WHERE id = ?').bind(id).first();
  if (!existe) return json({ ok: false, error: 'charla_no_encontrada' }, 404, cors);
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
