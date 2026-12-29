import regularUrl from '@fontsource/roboto-condensed/files/roboto-condensed-latin-300-normal.woff?url';
import negritaUrl from '@fontsource/roboto-condensed/files/roboto-condensed-latin-700-normal.woff?url';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { leerExcel } from './excel.js';
import { crearCertificado } from './certificado.js';
import { avisar, cerrarAviso, confirmarRed } from './avisos.js';
import { textoDuracion } from './duracion.js';
import { dibujarAfiche, cargarImagen, qrComoPng } from './afiche.js';
import { construirRespaldo, excelDe, descargar, nombreSeguro } from './respaldo.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const $ = (s) => document.querySelector(s);
const { base, site } = document.body.dataset;
const urlRegistro = (t) => `${site || location.origin}${base}registro/?t=${t}`; // siempre la dirección publicada, no localhost
const urlEnvio = (document.body.dataset.worker ?? '').replace(/\/+$/, '');
let token = ''; // sesión firmada por el Worker; solo vive en memoria

/* Entrada: la contraseña se verifica en el Worker */
$('#form-entrada').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!urlEnvio) return avisar('Falta la dirección del servidor (URL_CLOUDFLARE en .env).', 'error', { titulo: 'Sin ruta al servidor', clave: 'login' });
  $('#form-entrada button').disabled = true;
  try {
    const r = await fetch(`${urlEnvio}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave: $('#clave').value }),
    });
    const j = await r.json();
    if (!j.ok) {
      if (j.error === 'demasiados_intentos') avisar('Demasiados intentos seguidos. Espera unos minutos antes de volver a probar.', 'aviso', { titulo: 'Límite de intentos (rate limit)', clave: 'login' });
      else avisar('Contraseña incorrecta.', 'error', { titulo: 'Acceso denegado', clave: 'login' });
      return;
    }
    token = j.token;
  } catch {
    avisar('No se pudo conectar con el servidor. Revisa tu conexión a internet.', 'error', { titulo: 'Sin respuesta (timeout)', clave: 'login' });
    return;
  } finally {
    $('#form-entrada button').disabled = false;
  }
  $('#clave').value = '';
  cerrarAviso('login');
  $('#entrada').hidden = true;
  $('#app').hidden = false;
  $('#portada').classList.add('animar');
  mostrarCupo(true);
  revisarRetencion();
  pintarAfiche();
});

$('#portada').addEventListener('click', (e) => (e.currentTarget.hidden = true));

/* Pestañas */
document.querySelectorAll('nav button').forEach((boton) =>
  boton.addEventListener('click', () => {
    const botones = [...document.querySelectorAll('nav button')];
    const antes = botones.findIndex((b) => b.classList.contains('activa'));
    // La pestaña nueva entra desde el lado hacia el que se avanza.
    $('#app').style.setProperty('--sentido', botones.indexOf(boton) < antes ? -1 : 1);
    botones.forEach((b) => b.classList.toggle('activa', b === boton));
    document.querySelectorAll('#app > section').forEach((s) => (s.hidden = s.id !== boton.dataset.tab));
  })
);

const hoy = () => new Date().toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit', year: 'numeric' });

/* Desde Excel */
let datos = null;
let recursos = null;
let turno = 0;

async function bajar(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`No se pudo cargar ${url}`);
  return r.arrayBuffer();
}

// El fondo lleva la firma: lo entrega el Worker, en base64, solo con sesión.
async function bajarFondo() {
  const r = await fetch(`${urlEnvio}/fondo`, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) throw new Error('Sesión vencida. Recarga la página y entra de nuevo.');
  if (!r.ok) throw new Error('No se pudo cargar el fondo del certificado.');
  return Uint8Array.from(atob((await r.text()).trim()), (c) => c.charCodeAt(0)).buffer;
}

async function cargarRecursos() {
  recursos ??= await Promise.all([bajarFondo(), bajar(regularUrl), bajar(negritaUrl)]);
  return recursos;
}

const evento = () => Object.fromEntries(new FormData($('#campos')));
const asistentes = () => datos?.participantes.filter((p) => p.asistio) ?? [];

async function dibujar(bytes) {
  const tarea = pdfjs.getDocument({ data: bytes });
  const pagina = await (await tarea.promise).getPage(1);
  const viewport = pagina.getViewport({ scale: 2 });
  const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
  await pagina.render({ canvas, viewport }).promise;
  await tarea.destroy();
  return canvas;
}

async function actualizar() {
  const mio = ++turno;
  const lista = asistentes();
  const ev = evento();
  const incompleto = Object.values(ev).some((v) => !v.trim());
  const listo = lista.length && !datos.errores.length && !incompleto;
  $('#enviar').disabled = !listo;
  $('#prueba').disabled = !listo;
  if (datos && incompleto) avisar('Completa título, fecha y duración para generar los certificados.', 'aviso', { titulo: 'Trama incompleta', clave: 'campos', ms: 5000 });
  else cerrarAviso('campos');

  if (!lista.length || incompleto) return ($('#vista').hidden = true);
  try {
    const [fondo, regular, negrita] = await cargarRecursos();
    const p = lista[$('#quien').value] ?? lista[0];
    const bytes = await crearCertificado({
      fondo, regular, negrita, evento: ev,
      nombre: `${p.nombres} ${p.apellidos}`,
      emision: new Date().toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit', year: 'numeric' }),
    });
    const lienzo = await dibujar(bytes);
    if (mio !== turno) return; // llegó un cambio más reciente
    $('#vista').replaceChildren(lienzo);
    $('#vista').hidden = false;
  } catch (error) {
    avisar(`No se pudo crear la vista previa: ${error.message}`, 'error', { titulo: 'Fallo al generar el certificado', clave: 'vista' });
  }
}

$('#archivo').addEventListener('change', async (e) => {
  const archivo = e.target.files[0];
  if (!archivo) return;
  datos = null;
  enviados.clear();
  cerrarAviso('archivo');
  $('#errores').replaceChildren();
  $('#quien').replaceChildren();
  $('#quien').disabled = true;
  $('#campos').reset();
  $('#nombre-archivo').textContent = archivo.name;
  try {
    datos = await leerExcel(await archivo.arrayBuffer());
  } catch (error) {
    avisar(error.message, 'error', { titulo: 'Archivo no reconocido', clave: 'archivo' });
    $('#resumen').textContent = 'Sube un archivo para ver el resumen.';
    return actualizar();
  }
  for (const [campo, v] of Object.entries(datos.evento)) $('#campos').elements[campo].value = v;
  const lista = asistentes();
  $('#resumen').textContent =
    `Participantes: ${datos.participantes.length} · Asistentes: ${lista.length} · Errores: ${datos.errores.length}`;
  $('#errores').replaceChildren(...datos.errores.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  if (datos.errores.length) avisar(`Se encontraron ${datos.errores.length} problemas en el Excel. Corrígelos y vuelve a subirlo (están listados en la tarjeta).`, 'aviso', { titulo: 'Tramas con errores', clave: 'archivo' });
  else if (lista.length) avisar(`${lista.length} asistentes listos para recibir su certificado.`, 'ok', { titulo: 'Enlace establecido', clave: 'archivo', ms: 4000 });
  $('#quien').replaceChildren(...lista.map((p, i) => new Option(`${p.nombres} ${p.apellidos}`, i)));
  $('#quien').disabled = !lista.length;
  e.target.value = ''; // permite volver a subir el mismo archivo corregido
  actualizar();
});

let espera;
$('#campos').addEventListener('input', () => {
  clearTimeout(espera);
  $('#enviar').disabled = true;
  $('#prueba').disabled = true;
  espera = setTimeout(actualizar, 400);
});
$('#campos').addEventListener('submit', (e) => e.preventDefault());
$('#quien').addEventListener('change', actualizar);
/* Envío: un correo por petición al Worker; la cola vive aquí y reintenta los fallidos. */
const enviados = new Set();
const aBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function enviarUno(p, ev, recursosPdf, charlaId, extra = {}) {
  const [fondo, regular, negrita] = recursosPdf;
  const bytes = await crearCertificado({
    fondo, regular, negrita, evento: ev,
    nombre: `${p.nombres} ${p.apellidos}`,
    emision: ev.emision ?? hoy(),
  });
  let ultimo;
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const r = await fetch(`${urlEnvio}/enviar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          charlaId,
          emision: ev.emision ?? hoy(),
          ...extra,
          para: p.correo,
          asunto: `${extra.prueba ? '[PRUEBA] ' : ''}Certificado: ${ev.titulo}`,
          texto: [
            `Estimado/a ${p.nombres} ${p.apellidos}:`,
            '',
            `Agradecemos su participación en la charla "${ev.titulo}", realizada el ${ev.fecha.split('-').reverse().join('/')} con una duración de ${textoDuracion(ev.duracion)}.`,
            '',
            'Adjunto a este correo encontrará su certificado de asistencia en formato PDF.',
            '',
            'Este mensaje fue enviado desde una cuenta de uso exclusivo para la entrega de certificados. Si no esperaba este correo, puede ignorarlo.',
            '',
            'Atentamente,',
            'Comisión de Vinculación',
            'Departamento de Electrónica, Telecomunicaciones y Redes de Información (DETRI)',
            'Escuela Politécnica Nacional',
          ].join('\n'),
          nombreArchivo: `Certificado ${p.apellidos} ${p.nombres}.pdf`,
          pdfBase64: aBase64(bytes),
        }),
      });
      const j = await r.json();
      if (j.ok) return;
      ultimo = j.error;
      if (r.status === 401) throw new Error('Sesión vencida. Recarga la página y entra de nuevo.');
      if (r.status === 429) throw new Error(`Cupo diario agotado (${j.usados} de ${j.limite}). Los pendientes quedan para más tarde.`);
    } catch (e) {
      ultimo = e.message;
      if (e.message.startsWith('Sesión') || e.message.startsWith('Cupo')) throw e;
    }
    await new Promise((res) => setTimeout(res, 1500 * intento));
  }
  throw new Error(ultimo || 'error desconocido');
}

// Pregunta si la charla es una existente con el título o la fecha corregidos.
// Devuelve el id de la charla existente, 'nueva' o null si se cancela.
function preguntarParecida(parecidas) {
  const dlg = $('#parecida');
  const fmt = (iso) => iso.split('-').reverse().join('/');
  const boton = (texto, valor, clase = '') => Object.assign(document.createElement('button'), { textContent: texto, value: String(valor), className: clase });
  $('#lista-parecidas').replaceChildren(...parecidas.map((c) =>
    Object.assign(document.createElement('li'), { textContent: `${c.titulo} (${fmt(c.fecha)})` })));
  $('#botones-parecida').replaceChildren(
    ...parecidas.map((c) => boton(`Es la misma: ${c.titulo}`.slice(0, 60), c.id)),
    boton('Es otra charla', 'nueva'),
    boton('Cancelar', '', 'secundario'),
  );
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((res) =>
    dlg.addEventListener('close', () => res(dlg.returnValue === 'nueva' ? 'nueva' : Number(dlg.returnValue) || null), { once: true }));
}

// Cupo diario de Gmail: envíos de las últimas 24 h (solo los hechos desde esta web).
let cupoActual = null;
async function mostrarCupo(alertar = false) {
  try {
    const r = await fetch(`${urlEnvio}/cupo`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    cupoActual = j;
    if (alertar && j.usados / j.limite >= 0.8) avisar(`Ya se usó el ${Math.round((j.usados / j.limite) * 100)}% del cupo de envíos de las últimas 24 h (${j.usados} de ${j.limite}).`, 'aviso', { titulo: 'Congestión: cupo casi agotado', clave: 'cupo' });
    $('#cupo').textContent = `Cupo de envíos (últimas 24 h): ${j.usados} de ${j.limite} usados · ${Math.max(j.limite - j.usados, 0)} disponibles.`;
  } catch {
    cupoActual = null;
    $('#cupo').textContent = 'No se pudo consultar el cupo de envíos.';
  }
}

// Envía los certificados uno por uno; devuelve los que fallaron (texto "correo (motivo)").
async function enviarCola(pendientes, ev, charlaId, avisar) {
  const recursosPdf = await cargarRecursos();
  const fallidos = [];
  for (const [i, p] of pendientes.entries()) {
    avisar(`Enviando ${i + 1} de ${pendientes.length}: ${p.correo}…`, i / pendientes.length);
    try {
      await enviarUno(p, ev, recursosPdf, charlaId);
      enviados.add(p.correo.toLowerCase());
    } catch (e) {
      if (e.message.startsWith('Sesión') || e.message.startsWith('Cupo')) throw e;
      fallidos.push(`${p.correo} (${e.message})`);
    }
  }
  return fallidos;
}

let enviando = false;
$('#enviar').addEventListener('click', async () => {
  if (enviando) return;
  if (!urlEnvio) return avisar('Falta la dirección del servidor (URL_CLOUDFLARE en .env).', 'error', { titulo: 'Sin ruta al servidor', clave: 'envio' });
  enviando = true;
  $('#enviar').disabled = true;
  const ev = evento();
  const lista = asistentes();
  const fallidos = [];
  let pendientes = lista;
  let charlaId;
  try {
    // 1. Guardar la charla: el servidor recuerda quién ya recibió su certificado.
    avisar('Registrando la charla y los participantes…', 'info', { titulo: 'Abriendo sesión de transmisión', clave: 'envio' });
    const cuerpo = {
      titulo: ev.titulo, fecha: ev.fecha, duracion: Number(ev.duracion),
      participantes: datos.participantes.map((q) => ({
        correo: q.correo, nombres: q.nombres, apellidos: q.apellidos, asistio: q.asistio,
      })),
    };
    const guardar = (extra = {}) => fetch(`${urlEnvio}/charla`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...cuerpo, ...extra }),
    });
    let g = await guardar();
    if (g.status === 401) throw new Error('Sesión vencida. Recarga la página y entra de nuevo.');
    let gj = await g.json();
    if (gj.error === 'charla_parecida') {
      const decision = await preguntarParecida(gj.parecidas);
      if (!decision) throw new Error('Cancelado. No se envió nada.');
      g = await guardar(decision === 'nueva' ? { esNueva: true } : { reemplazarId: decision });
      gj = await g.json();
    }
    if (!gj.ok) throw new Error(`No se pudo guardar la charla (${gj.error})`);
    charlaId = gj.charlaId;
    ev.emision = gj.emision ?? hoy(); // se fija en el primer envío
    gj.enviados.forEach((c) => enviados.add(c));
    pendientes = lista.filter((q) => !enviados.has(q.correo.toLowerCase()));
    if (!pendientes.length) {
      avisar(`Los ${lista.length} certificados de esta charla ya fueron enviados. No se repitió ningún envío.`, 'ok', { titulo: 'Sin tráfico pendiente', clave: 'envio' });
      return;
    }
    await mostrarCupo();
    if (cupoActual) {
      const libres = Math.max(cupoActual.limite - cupoActual.usados, 0);
      if (!libres) throw new Error(`Cupo diario agotado (${cupoActual.usados} de ${cupoActual.limite}). Intenta más tarde.`);
      if (pendientes.length > libres) {
        if (!(await confirmarRed(`Hay ${pendientes.length} certificados pendientes y solo quedan ${libres} de cupo.\n\nSe enviarán ${libres} ahora y el resto quedará pendiente (Historial > Reenviar pendientes).`, { titulo: 'Ancho de banda limitado' }))) {
          throw new Error('Cancelado. No se envió nada.');
        }
        pendientes = pendientes.slice(0, libres);
      }
    }
    fallidos.push(...(await enviarCola(pendientes, ev, charlaId, (t, f) => avisar(t, 'info', { titulo: 'Transmitiendo certificados', clave: 'envio', progreso: f }))));
    if (fallidos.length) avisar(`Enviados ${pendientes.length - fallidos.length} de ${pendientes.length}. Fallaron: ${fallidos.join('; ')}. Pulsa Enviar de nuevo para reintentar solo esos.`, 'error', { titulo: 'Paquetes perdidos', clave: 'envio' });
    else avisar(`Listo: ${enviados.size} de ${lista.length} certificados enviados.`, 'ok', { titulo: 'Transmisión completa', clave: 'envio' });
    if (!fallidos.length && lista.every((q) => enviados.has(q.correo.toLowerCase()))) await respaldar(charlaId);
  } catch (e) {
    const cupoAgotado = e.message.startsWith('Cupo');
    avisar(e.message.startsWith('Cancelado') ? e.message : `Envío detenido: ${e.message}`,
      e.message.startsWith('Cancelado') ? 'aviso' : 'error',
      { titulo: cupoAgotado ? 'Ancho de banda agotado' : e.message.startsWith('Sesión') ? 'Sesión expirada (TTL agotado)' : 'Enlace interrumpido', clave: 'envio' });
  } finally {
    enviando = false;
    $('#enviar').disabled = false;
    mostrarCupo();
  }
});

/* Enviarme una prueba: un certificado de ejemplo a un correo propio; no se guarda ni cuenta como envío. */
$('#correo-prueba').value = localStorage.getItem('correoPrueba') ?? '';
$('#prueba').addEventListener('click', async () => {
  const destino = $('#correo-prueba').value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destino)) return avisar('Escribe un correo válido para la prueba.', 'aviso', { titulo: 'Dirección no válida', clave: 'prueba' });
  if (enviando) return;
  enviando = true;
  $('#prueba').disabled = true;
  avisar(`Enviando un certificado de ejemplo a ${destino}…`, 'info', { titulo: 'Ping de prueba', clave: 'prueba' });
  try {
    localStorage.setItem('correoPrueba', destino);
    const lista = asistentes();
    const p = lista[$('#quien').value] ?? lista[0];
    await enviarUno({ ...p, correo: destino }, evento(), await cargarRecursos(), null, { prueba: true });
    avisar(`Prueba enviada a ${destino}. Revisa también la carpeta de no deseados.`, 'ok', { titulo: 'Respuesta recibida (pong)', clave: 'prueba' });
  } catch (e) {
    avisar(`No se pudo enviar la prueba: ${e.message}`, 'error', { titulo: 'Sin respuesta al ping', clave: 'prueba' });
  } finally {
    enviando = false;
    $('#prueba').disabled = false;
  }
});

/* ---------- Charlas recientes, asistencia y respaldo ---------- */
const LIMITE_CHARLAS = 5;   // se avisa al llegar a este número
const DIAS_AVISO = 90;      // y cuando una charla lleva más de 90 días guardada

const api = async (ruta, { json, ...opciones } = {}) => {
  const r = await fetch(`${urlEnvio}${ruta}`, {
    ...opciones,
    headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  if (r.status === 401) throw new Error('Sesión vencida. Recarga la página y entra de nuevo.');
  return r.json();
};
const fecha = (iso) => iso.split('-').reverse().join('/');
const celda = (t) => Object.assign(document.createElement('td'), { textContent: t });
const boton = (t, clase, accion, id) =>
  Object.assign(document.createElement('button'), { type: 'button', textContent: t, className: clase, onclick: () => accion(id) });
let charlas = [];

const evDe = (c) => ({ titulo: c.titulo, fecha: c.fecha, duracion: String(c.duracion), emision: c.emision ?? hoy() });
const finDe = (c) => (c.inicioUtc ? Date.parse(c.inicioUtc) + c.duracion * 3600000 : 0);
// La asistencia se puede marcar desde 30 min antes del final (a veces la charla termina antes), nunca antes del inicio.
const aperturaAsistencia = (c) => (c.inicioUtc ? Math.max(Date.parse(c.inicioUtc), finDe(c) - 30 * 60000) : 0);
const finalizada = (c) => Date.now() >= aperturaAsistencia(c);
const hhmm = (ms) => new Date(ms).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Guayaquil' });
const estadoRegistro = (c) => (!c.inicioUtc ? 'Desde Excel' : Date.now() < Date.parse(c.inicioUtc) ? `Abierto hasta ${c.hora}` : 'Cerrado');
const diasDesde = (iso) => (Date.now() - Date.parse(`${iso}T12:00:00-05:00`)) / 864e5;
const errorDe = (e) => (e.message.startsWith('Cupo') ? 'Ancho de banda agotado' : e.message.startsWith('Sesión') ? 'Sesión expirada (TTL agotado)' : 'Enlace interrumpido');

function alertaRetencion(emitir = false) {
  const n = charlas.length;
  const viejas = charlas.filter((c) => diasDesde(c.fecha) > DIAS_AVISO).length;
  let msg = '';
  if (n >= LIMITE_CHARLAS) msg = `Hay ${n} charlas guardadas (el límite recomendado es ${LIMITE_CHARLAS}). Descarga el respaldo de las charlas ya realizadas y bórralas para no acumular datos personales.`;
  else if (viejas) msg = `${viejas} charla(s) llevan más de ${DIAS_AVISO} días guardadas. Descarga su respaldo y bórralas.`;
  const el = $('#alerta-retencion');
  el.textContent = msg;
  el.hidden = !msg;
  if (msg && emitir) avisar(msg, 'aviso', { titulo: 'Almacenamiento casi lleno', clave: 'retencion', ms: 14000 });
}

async function revisarRetencion() {
  try {
    const j = await api('/charlas');
    if (j.ok) { charlas = j.charlas; alertaRetencion(true); }
  } catch { /* el aviso es opcional */ }
}

async function cargarHistorial() {
  const estado = $('#estado-historial');
  try {
    const j = await api('/charlas');
    if (!j.ok) throw new Error(j.error);
    charlas = j.charlas;
  } catch (e) {
    estado.textContent = '';
    return avisar(`No se pudo cargar las charlas: ${e.message}`, 'error', { titulo: 'Sin respuesta de la base de datos', clave: 'historial' });
  }
  cerrarAviso('historial');
  alertaRetencion();
  estado.textContent = charlas.length ? '' : 'Todavía no hay charlas guardadas. Crea una en la pestaña Crear.';
  $('#filas-historial').replaceChildren(...charlas.map((c) => {
    const tr = document.createElement('tr');
    const pend = c.asistentes - c.enviados;
    const completo = c.asistentes > 0 && pend === 0;
    const titulo = document.createElement('td');
    titulo.append(c.titulo);
    if (c.lugar) titulo.append(Object.assign(document.createElement('small'), { className: 'chico', textContent: c.lugar }));
    const acciones = document.createElement('td');
    const grupo = Object.assign(document.createElement('div'), { className: 'acciones' });
    grupo.append(boton('Gestionar', '', abrirGestion, c.id));
    if (pend > 0 && finalizada(c)) { const b = boton('Pendientes', 'secundario', enviarDeCharla, c.id); b.title = 'Enviar los certificados pendientes'; grupo.append(b); }
    if (c.token) grupo.append(boton('Enlace', 'secundario', copiarEnlace, c.id), boton('QR', 'secundario', bajarQr, c.id));
    grupo.append(boton('Excel', 'secundario', exportarExcel, c.id));
    if (completo) grupo.append(boton(c.respaldoEn ? 'Respaldo ✓' : 'Respaldo', 'secundario', respaldar, c.id));
    grupo.append(boton('Borrar', 'borrar', pedirBorrado, c.id));
    acciones.append(grupo);
    const antiguo = diasDesde(c.fecha) > DIAS_AVISO ? ' · +90 días' : '';
    tr.append(
      titulo, celda(`${fecha(c.fecha)}${c.hora ? ` ${c.hora}` : ''}${antiguo}`), celda(estadoRegistro(c)), celda(c.total),
      celda(c.asistentes), celda(`${c.enviados} / ${c.asistentes}${c.errores ? ` (${c.errores} con error)` : ''}`), acciones,
    );
    return tr;
  }));
}
document.querySelector('nav button[data-tab="historial"]').addEventListener('click', () => cargarHistorial());

async function copiarEnlace(id) {
  const c = charlas.find((x) => x.id === id);
  try {
    await navigator.clipboard.writeText(urlRegistro(c.token));
    avisar(`Enlace de registro de «${c.titulo}» copiado.`, 'ok', { titulo: 'Enlace copiado', clave: 'enlace', ms: 4000 });
  } catch {
    avisar(urlRegistro(c.token), 'aviso', { titulo: 'Copia este enlace a mano', clave: 'enlace' });
  }
}

async function bajarQr(id) {
  const c = charlas.find((x) => x.id === id);
  descargarUrl(await qrComoPng(urlRegistro(c.token)), `QR ${nombreSeguro(c.titulo)}.png`);
}
function descargarUrl(href, nombre) {
  const a = Object.assign(document.createElement('a'), { href, download: nombre });
  document.body.append(a);
  a.click();
  a.remove();
}

/* ----- Envío desde una charla guardada ----- */
async function limitarPorCupo(pendientes) {
  await mostrarCupo();
  if (!cupoActual) return pendientes;
  const libres = Math.max(cupoActual.limite - cupoActual.usados, 0);
  if (!libres) throw new Error(`Cupo diario agotado (${cupoActual.usados} de ${cupoActual.limite}). Intenta más tarde.`);
  if (pendientes.length <= libres) return pendientes;
  if (!(await confirmarRed(`Hay ${pendientes.length} certificados pendientes y solo quedan ${libres} de cupo.\n\nSe enviarán ${libres} ahora y el resto quedará pendiente.`, { titulo: 'Ancho de banda limitado' }))) {
    throw new Error('Cancelado. No se envió nada.');
  }
  return pendientes.slice(0, libres);
}

// Envía el certificado a quienes asistieron y aún no lo reciben. Si con esto todos quedan enviados, descarga el respaldo.
async function enviarDeCharla(id) {
  if (enviando) return;
  enviando = true;
  let completo = false;
  try {
    const j = await api(`/charla/${id}`);
    if (!j.ok) throw new Error(j.error);
    const ev = evDe(j.charla);
    const todos = j.participantes.filter((p) => p.asistio && p.estado !== 'enviado')
      .map((p) => ({ correo: p.correo, nombres: p.nombres, apellidos: p.apellidos }));
    if (!todos.length) avisar('No hay envíos pendientes en esta charla.', 'ok', { titulo: 'Sin tráfico pendiente', clave: 'reenvio' });
    else {
      const lista = await limitarPorCupo(todos);
      const fallidos = await enviarCola(lista, ev, id, (t, f) => avisar(t, 'info', { titulo: 'Transmitiendo certificados', clave: 'reenvio', progreso: f }));
      if (fallidos.length) avisar(`Fallaron ${fallidos.length}: ${fallidos.join('; ')}. Vuelve a enviar para reintentar solo esos.`, 'error', { titulo: 'Paquetes perdidos', clave: 'reenvio' });
      else avisar(`Se enviaron ${lista.length} certificados.`, 'ok', { titulo: 'Transmisión completa', clave: 'reenvio' });
      completo = !fallidos.length && lista.length === todos.length;
    }
  } catch (e) {
    avisar(e.message.startsWith('Cancelado') ? e.message : `Envío detenido: ${e.message}`, e.message.startsWith('Cancelado') ? 'aviso' : 'error', { titulo: errorDe(e), clave: 'reenvio' });
  } finally {
    enviando = false;
    mostrarCupo();
  }
  await cargarHistorial();
  if (completo) await respaldar(id);
}

/* ----- Respaldo: ZIP con certificados + Excel; habilita el borrado ----- */
async function respaldar(id) {
  try {
    const j = await api(`/charla/${id}`);
    if (!j.ok) throw new Error(j.error);
    if (j.participantes.some((p) => p.asistio && p.estado !== 'enviado')) {
      throw new Error('Hay certificados sin enviar: el respaldo se descarga cuando todos estén enviados.');
    }
    if (!j.participantes.some((p) => p.asistio)) throw new Error('Nadie está marcado como asistente.');
    const [fondo, regular, negrita] = await cargarRecursos();
    const ev = evDe(j.charla);
    avisar('Empaquetando los certificados y el Excel…', 'info', { titulo: 'Preparando respaldo', clave: 'respaldo', progreso: 0 });
    const zip = await construirRespaldo(
      j,
      (p) => crearCertificado({ fondo, regular, negrita, evento: ev, nombre: `${p.nombres} ${p.apellidos}`, emision: ev.emision }),
      (i, n) => avisar(`Certificado ${i + 1} de ${n}…`, 'info', { titulo: 'Preparando respaldo', clave: 'respaldo', progreso: i / n }),
    );
    descargar(zip, `Respaldo ${nombreSeguro(j.charla.titulo)} ${j.charla.fecha}.zip`, 'application/zip');
    const m = await api(`/charla/${id}/respaldo`, { method: 'POST' });
    if (!m.ok) throw new Error(m.error);
    avisar('Se descargó el ZIP con los certificados y el Excel. Ya puedes borrar esta charla cuando quieras.', 'ok', { titulo: 'Respaldo descargado', clave: 'respaldo' });
    if (!$('#historial').hidden) cargarHistorial();
  } catch (e) {
    avisar(`No se pudo crear el respaldo: ${e.message}`, 'error', { titulo: 'Respaldo fallido', clave: 'respaldo' });
  }
}

async function exportarExcel(id) {
  try {
    const j = await api(`/charla/${id}`);
    if (!j.ok) throw new Error(j.error);
    descargar(await excelDe(j), `${nombreSeguro(j.charla.titulo)} ${j.charla.fecha}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    avisar('La lista se descargó como archivo Excel.', 'ok', { titulo: 'Descarga completa', clave: 'excel', ms: 4000 });
  } catch (e) {
    avisar(`No se pudo exportar: ${e.message}`, 'error', { titulo: 'Exportación fallida', clave: 'excel' });
  }
}

/* ----- Gestión de una charla: registros y asistencia ----- */
let g = null;       // detalle de la charla abierta
let gSucio = false; // hay cambios de asistencia sin guardar

async function abrirGestion(id) {
  try {
    const j = await api(`/charla/${id}`);
    if (!j.ok) throw new Error(j.error);
    g = j;
    gSucio = false;
    renderGestion();
    if (!$('#gestion').open) $('#gestion').showModal();
  } catch (e) {
    avisar(`No se pudo abrir la charla: ${e.message}`, 'error', { titulo: 'Sin respuesta', clave: 'gestion' });
  }
}

function botonesGestion() {
  const fin = finalizada(g.charla);
  const porEnviar = g.participantes.filter((p) => p.asistio && p.estado !== 'enviado').length;
  $('#g-todos').disabled = $('#g-guardar').disabled = $('#g-agregar').disabled = !fin;
  $('#g-enviar').disabled = !fin || porEnviar === 0;
  $('#g-enviar').textContent = porEnviar ? `Enviar certificados (${porEnviar})` : 'Enviar certificados';
}

function renderGestion() {
  const c = g.charla;
  const fin = finalizada(c);
  $('#g-titulo').textContent = c.titulo;
  $('#g-info').textContent = [fecha(c.fecha), c.hora, c.lugar, `${g.participantes.length} inscritos`].filter(Boolean).join(' · ');
  $('#g-aviso').textContent = fin
    ? 'Marca quién asistió y guarda. Solo ellos recibirán el certificado.'
    : `La asistencia se podrá marcar a partir de las ${hhmm(aperturaAsistencia(c))} (30 minutos antes de que termine la charla).`;
  $('#g-filas').replaceChildren(...g.participantes.map((p) => {
    const tr = document.createElement('tr');
    const marca = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!p.asistio, disabled: !fin || p.estado === 'enviado' });
    marca.addEventListener('change', () => { p.asistio = marca.checked ? 1 : 0; gSucio = true; botonesGestion(); });
    const tdMarca = document.createElement('td');
    tdMarca.append(marca);
    const interes = celda(p.interes ?? '');
    interes.className = 'interes';
    const envio = p.estado === 'enviado' ? 'Enviado' : p.estado === 'error' ? `Error: ${p.error ?? ''}` : p.asistio ? 'Pendiente' : '—';
    tr.append(tdMarca, celda(`${p.apellidos} ${p.nombres}`), celda(p.correo), celda(p.entidad ?? ''), celda(p.semestre ?? ''), interes, celda(envio));
    return tr;
  }));
  botonesGestion();
}

async function guardarAsistencia() {
  const cambios = g.participantes.filter((p) => p.estado !== 'enviado').map((p) => ({ correo: p.correo, asistio: !!p.asistio }));
  const j = await api(`/charla/${g.charla.id}/asistencia`, { method: 'POST', json: { cambios } });
  if (!j.ok) throw new Error(j.error === 'charla_no_finalizada' ? 'todavía no se puede marcar la asistencia' : j.error);
  gSucio = false;
}

$('#g-todos').addEventListener('click', () => {
  g.participantes.forEach((p) => { if (p.estado !== 'enviado') p.asistio = 1; });
  gSucio = true;
  renderGestion();
});
$('#g-guardar').addEventListener('click', async () => {
  try {
    await guardarAsistencia();
    avisar('La asistencia quedó guardada.', 'ok', { titulo: 'Asistencia guardada', clave: 'gestion', ms: 4000 });
    await abrirGestion(g.charla.id);
    cargarHistorial();
  } catch (e) {
    avisar(`No se pudo guardar la asistencia: ${e.message}`, 'error', { titulo: 'Asistencia no guardada', clave: 'gestion' });
  }
});
$('#g-enviar').addEventListener('click', async () => {
  try {
    if (gSucio) await guardarAsistencia();
  } catch (e) {
    return avisar(`No se pudo guardar la asistencia: ${e.message}`, 'error', { titulo: 'Asistencia no guardada', clave: 'gestion' });
  }
  const id = g.charla.id;
  $('#gestion').close(); // el progreso se ve en los avisos
  await enviarDeCharla(id);
});
$('#g-cerrar').addEventListener('click', async () => {
  if (gSucio && !(await confirmarRed('Hay cambios de asistencia sin guardar. Si cierras se pierden.', { titulo: 'Cambios sin guardar', si: 'Cerrar sin guardar' }))) return;
  $('#gestion').close();
});
$('#g-agregar').addEventListener('click', () => {
  $('#form-agregar').reset();
  $('#agregar').returnValue = '';
  $('#agregar').showModal();
});
$('#agregar').addEventListener('close', async () => {
  if ($('#agregar').returnValue !== 'si') return;
  const f = Object.fromEntries(new FormData($('#form-agregar')));
  try {
    const j = await api(`/charla/${g.charla.id}/participante`, { method: 'POST', json: f });
    if (!j.ok) throw new Error(j.error === 'datos_invalidos' ? 'revisa nombres, apellidos y correo' : j.error);
    avisar(`${f.nombres} ${f.apellidos} quedó agregado como asistente.`, 'ok', { titulo: 'Participante agregado', clave: 'gestion', ms: 4000 });
    await abrirGestion(g.charla.id);
    cargarHistorial();
  } catch (e) {
    avisar(`No se pudo agregar: ${e.message}`, 'error', { titulo: 'Alta fallida', clave: 'gestion' });
  }
});

/* ----- Borrado: exige respaldo (el servidor lo comprueba) ----- */
let aBorrar = null;
function pedirBorrado(id) {
  aBorrar = charlas.find((c) => c.id === id);
  $('#titulo-borrar').textContent = aBorrar.titulo;
  const pend = aBorrar.asistentes - aBorrar.enviados;
  $('#aviso-borrado').textContent = !aBorrar.respaldoEn
    ? 'Esta charla todavía no tiene respaldo descargado.' + (pend > 0 ? ` Además, ${pend} asistentes no recibieron su certificado.` : '')
    : pend > 0 ? `Atención: ${pend} asistentes todavía no recibieron su certificado.` : '';
  $('#exportar-borrado').textContent = aBorrar.asistentes > 0 && pend === 0 ? 'Descargar respaldo (ZIP)' : 'Descargar lista (Excel)';
  $('#titulo-escrito').value = '';
  $('#confirmar-borrado').disabled = true;
  $('#confirmar').returnValue = '';
  $('#confirmar').showModal();
}
$('#exportar-borrado').addEventListener('click', () => {
  const completo = aBorrar.asistentes > 0 && aBorrar.asistentes === aBorrar.enviados;
  return completo ? respaldar(aBorrar.id) : exportarExcel(aBorrar.id);
});
$('#titulo-escrito').addEventListener('input', (e) => {
  $('#confirmar-borrado').disabled = e.target.value.trim() !== aBorrar.titulo;
});
$('#confirmar').addEventListener('close', async () => {
  if ($('#confirmar').returnValue !== 'si') return;
  try {
    let j = await api(`/charla/${aBorrar.id}`, { method: 'DELETE' });
    if (j.error === 'sin_respaldo') {
      if (!(await confirmarRed(`«${aBorrar.titulo}» no tiene respaldo descargado. Si la borras se pierden los registros, la asistencia y el estado de los envíos.`, { titulo: 'Borrar sin respaldo', si: 'Borrar de todas formas' }))) return;
      j = await api(`/charla/${aBorrar.id}?forzar=1`, { method: 'DELETE' });
    }
    if (!j.ok) throw new Error(j.error);
  } catch (e) {
    return avisar(`No se pudo borrar: ${e.message}`, 'error', { titulo: 'Borrado fallido', clave: 'borrado' });
  }
  avisar(`Se borró «${aBorrar.titulo}».`, 'ok', { titulo: 'Registro eliminado', clave: 'borrado' });
  cargarHistorial();
});

/* ---------- Crear charla y afiche con QR ---------- */
let creada = null;       // { id, token, url, datos } una vez creada
let fotoPonente = null;  // solo vive en el navegador
let recAfiche;
const datosCrear = () => Object.fromEntries(new FormData($('#form-crear')));
const datosAfiche = () => (creada ? creada.datos : datosCrear());

let colaAfiche = Promise.resolve();
function pintarAfiche() {
  colaAfiche = colaAfiche.then(async () => {
    try {
      recAfiche ??= Promise.all([cargarImagen(`${base}afiche/epn.png`), cargarImagen(`${base}detri_logo.png`)]);
      const [logoEpn, logoDetri] = await recAfiche;
      await dibujarAfiche($('#lienzo-afiche'), datosAfiche(), { logoEpn, logoDetri, fotoImg: fotoPonente, qrUrl: creada?.url });
    } catch (e) {
      avisar(`No se pudo dibujar el afiche: ${e.message}`, 'error', { titulo: 'Fallo al generar el afiche', clave: 'afiche' });
    }
  });
  return colaAfiche;
}

let esperaAfiche;
$('#form-crear').addEventListener('input', () => {
  clearTimeout(esperaAfiche);
  esperaAfiche = setTimeout(pintarAfiche, 250);
});
$('#foto-ponente').addEventListener('change', async (e) => {
  const archivo = e.target.files[0];
  try {
    fotoPonente = archivo ? await createImageBitmap(archivo) : null;
  } catch {
    fotoPonente = null;
    avisar('No se pudo leer esa imagen. Prueba con un JPG o PNG.', 'aviso', { titulo: 'Imagen no válida', clave: 'foto' });
  }
  pintarAfiche();
});

$('#crear-charla').addEventListener('click', async () => {
  if (creada) return;
  const d = datosCrear();
  if (!d.titulo.trim() || !d.fecha || !d.hora || !(Number(d.duracion) >= 5)) {
    return avisar('Completa al menos título, fecha, hora de inicio y duración.', 'aviso', { titulo: 'Trama incompleta', clave: 'crear', ms: 6000 });
  }
  $('#crear-charla').disabled = true;
  try {
    if (new Date(`${d.fecha}T${d.hora}:00-05:00`) <= new Date()
      && !(await confirmarRed('La hora de inicio ya pasó: el QR nacería vencido y nadie podría registrarse.', { titulo: 'Registro ya cerrado', si: 'Crear de todos modos' }))) return;
    const lista = await api('/charlas');
    if (lista.ok && lista.charlas.length >= LIMITE_CHARLAS
      && !(await confirmarRed(`Ya hay ${lista.charlas.length} charlas guardadas (límite recomendado: ${LIMITE_CHARLAS}).\n\nDescarga el respaldo de las charlas realizadas y bórralas en la pestaña Charlas.`, { titulo: 'Almacenamiento casi lleno', si: 'Crear de todas formas' }))) return;

    const crear = (extra = {}) => api('/charla/crear', { method: 'POST', json: { ...d, duracion: Number(d.duracion) / 60, ...extra } });
    let j = await crear();
    if (j.error === 'charla_parecida') {
      const parecidas = j.parecidas.map((c) => `• ${c.titulo} (${fecha(c.fecha)})`).join('\n');
      if (!(await confirmarRed(`Ya existe una charla parecida:\n${parecidas}\n\n¿Es una charla distinta?`, { titulo: 'Charla parecida', si: 'Sí, crear otra' }))) return;
      j = await crear({ esNueva: true });
    }
    if (!j.ok) {
      return avisar(j.error === 'charla_existente' ? 'Ya existe una charla con ese título y fecha.' : `No se pudo crear la charla (${j.error}).`, 'error', { titulo: 'Charla no creada', clave: 'crear' });
    }
    creada = { id: j.charlaId, token: j.token, url: urlRegistro(j.token), datos: d };
    $('#form-crear').querySelectorAll('input').forEach((i) => (i.disabled = true));
    $('#descargar-afiche').disabled = $('#copiar-enlace').disabled = false;
    $('#nueva-charla').hidden = false;
    await pintarAfiche();
    avisar(`El registro estará abierto hasta las ${d.hora}. Descarga el afiche y compártelo.`, 'ok', { titulo: 'Charla creada', clave: 'crear' });
  } catch (e) {
    avisar(`No se pudo crear la charla: ${e.message}`, 'error', { titulo: 'Enlace interrumpido', clave: 'crear' });
  } finally {
    $('#crear-charla').disabled = !!creada;
  }
});

$('#descargar-afiche').addEventListener('click', () =>
  $('#lienzo-afiche').toBlob((b) => descargar(b, `Afiche ${nombreSeguro(creada.datos.titulo)}.png`, 'image/png')));
$('#copiar-enlace').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(creada.url);
    avisar('Enlace de registro copiado.', 'ok', { titulo: 'Enlace copiado', clave: 'enlace', ms: 4000 });
  } catch {
    avisar(creada.url, 'aviso', { titulo: 'Copia este enlace a mano', clave: 'enlace' });
  }
});
$('#nueva-charla').addEventListener('click', () => {
  creada = null;
  fotoPonente = null;
  $('#form-crear').reset();
  $('#form-crear').querySelectorAll('input').forEach((i) => (i.disabled = false));
  $('#crear-charla').disabled = false;
  $('#descargar-afiche').disabled = $('#copiar-enlace').disabled = true;
  $('#nueva-charla').hidden = true;
  pintarAfiche();
});
