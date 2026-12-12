import regularUrl from '@fontsource/roboto-condensed/files/roboto-condensed-latin-300-normal.woff?url';
import negritaUrl from '@fontsource/roboto-condensed/files/roboto-condensed-latin-700-normal.woff?url';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { leerExcel } from './excel.js';
import { crearCertificado } from './certificado.js';
import { avisar, cerrarAviso, confirmarRed } from './avisos.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const $ = (s) => document.querySelector(s);
const { base } = document.body.dataset;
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

/* Inicio */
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
    emision: new Date().toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit', year: 'numeric' }),
  });
  let ultimo;
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const r = await fetch(`${urlEnvio}/enviar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          charlaId,
          ...extra,
          para: p.correo,
          asunto: `${extra.prueba ? '[PRUEBA] ' : ''}Certificado: ${ev.titulo}`,
          texto: [
            `Estimado/a ${p.nombres} ${p.apellidos}:`,
            '',
            `Agradecemos su participación en la charla "${ev.titulo}", realizada el ${ev.fecha.split('-').reverse().join('/')} con una duración de ${ev.duracion} ${Number(ev.duracion) === 1 ? 'hora' : 'horas'}.`,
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

/* Historial: datos reales de D1 */
const api = async (ruta, opciones = {}) => {
  const r = await fetch(`${urlEnvio}${ruta}`, { ...opciones, headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) throw new Error('Sesión vencida. Recarga la página y entra de nuevo.');
  return r.json();
};
const fecha = (iso) => iso.split('-').reverse().join('/');
const celda = (t) => Object.assign(document.createElement('td'), { textContent: t });
const boton = (t, clase, accion, id) =>
  Object.assign(document.createElement('button'), { textContent: t, className: clase, onclick: () => accion(id) });
let charlas = [];

async function cargarHistorial() {
  const estado = $('#estado-historial');
  try {
    const j = await api('/charlas');
    if (!j.ok) throw new Error(j.error);
    charlas = j.charlas;
  } catch (e) {
    estado.textContent = '';
    return avisar(`No se pudo cargar el historial: ${e.message}`, 'error', { titulo: 'Sin respuesta de la base de datos', clave: 'historial' });
  }
  cerrarAviso('historial');
  estado.textContent = charlas.length ? '' : 'Todavía no hay charlas guardadas.';
  $('#filas-historial').replaceChildren(...charlas.map((c) => {
    const tr = document.createElement('tr');
    const pend = c.asistentes - c.enviados;
    const acciones = document.createElement('td');
    if (pend > 0) acciones.append(boton('Reenviar pendientes', 'secundario', reenviarPendientes, c.id), ' ');
    acciones.append(boton('Excel', 'secundario', exportarExcel, c.id), ' ', boton('Borrar', 'borrar', pedirBorrado, c.id));
    tr.append(
      celda(c.titulo), celda(fecha(c.fecha)),
      celda(`${c.enviados} / ${c.asistentes}${c.errores ? ` (${c.errores} con error)` : ''}`),
      acciones,
    );
    return tr;
  }));
}
document.querySelector('nav button[data-tab="historial"]').addEventListener('click', () => cargarHistorial());

async function reenviarPendientes(id) {
  if (enviando) return;
  enviando = true;
  try {
    const j = await api(`/charla/${id}`);
    if (!j.ok) throw new Error(j.error);
    const ev = { titulo: j.charla.titulo, fecha: j.charla.fecha, duracion: String(j.charla.duracion) };
    const lista = j.participantes.filter((p) => p.asistio && p.estado !== 'enviado')
      .map((p) => ({ correo: p.correo, nombres: p.nombres, apellidos: p.apellidos }));
    if (!lista.length) avisar('No hay envíos pendientes en esta charla.', 'ok', { titulo: 'Sin tráfico pendiente', clave: 'reenvio' });
    else {
      const fallidos = await enviarCola(lista, ev, id, (t, f) => avisar(t, 'info', { titulo: 'Retransmitiendo pendientes', clave: 'reenvio', progreso: f }));
      if (fallidos.length) avisar(`Fallaron ${fallidos.length}: ${fallidos.join('; ')}.`, 'error', { titulo: 'Paquetes perdidos', clave: 'reenvio' });
      else avisar(`Se enviaron ${lista.length} certificados pendientes.`, 'ok', { titulo: 'Retransmisión completa', clave: 'reenvio' });
    }
  } catch (e) {
    avisar(`Envío detenido: ${e.message}`, 'error', { titulo: e.message.startsWith('Cupo') ? 'Ancho de banda agotado' : 'Enlace interrumpido', clave: 'reenvio' });
  } finally {
    enviando = false;
  }
  cargarHistorial();
}

async function exportarExcel(id) {
  const j = await api(`/charla/${id}`);
  if (!j.ok) return avisar(`No se pudo exportar: ${j.error}`, 'error', { titulo: 'Exportación fallida', clave: 'excel' });
  const { default: ExcelJS } = await import('exceljs');
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet('Participantes');
  hoja.addRow(['Apellidos', 'Nombres', 'Correo', 'Asistió', 'Estado del envío', 'Enviado en', 'Error']);
  hoja.getRow(1).font = { bold: true };
  for (const p of j.participantes) {
    hoja.addRow([p.apellidos, p.nombres, p.correo, p.asistio ? 'SI' : 'NO', p.estado, p.enviadoEn ?? '', p.error ?? '']);
  }
  hoja.columns.forEach((c, i) => (c.width = [22, 22, 32, 9, 16, 20, 40][i]));
  const blob = new Blob([await libro.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `${j.charla.titulo.replace(/[^\w\- ]/g, '').trim() || 'charla'} ${j.charla.fecha}.xlsx`,
  });
  a.click();
  URL.revokeObjectURL(a.href);
  avisar('La lista se descargó como archivo Excel.', 'ok', { titulo: 'Descarga completa', clave: 'excel', ms: 4000 });
}

let aBorrar = null;
function pedirBorrado(id) {
  aBorrar = charlas.find((c) => c.id === id);
  $('#titulo-borrar').textContent = aBorrar.titulo;
  const pend = aBorrar.asistentes - aBorrar.enviados;
  $('#aviso-borrado').textContent = pend > 0
    ? `Atención: ${pend} asistentes todavía no recibieron su certificado.` : '';
  $('#titulo-escrito').value = '';
  $('#confirmar-borrado').disabled = true;
  $('#confirmar').returnValue = '';
  $('#confirmar').showModal();
}
$('#exportar-borrado').addEventListener('click', () => exportarExcel(aBorrar.id));
$('#titulo-escrito').addEventListener('input', (e) => {
  $('#confirmar-borrado').disabled = e.target.value.trim() !== aBorrar.titulo;
});
$('#confirmar').addEventListener('close', async () => {
  if ($('#confirmar').returnValue !== 'si') return;
  try {
    const j = await api(`/charla/${aBorrar.id}`, { method: 'DELETE' });
    if (!j.ok) throw new Error(j.error);
  } catch (e) {
    return avisar(`No se pudo borrar: ${e.message}`, 'error', { titulo: 'Borrado fallido', clave: 'borrado' });
  }
  avisar(`Se borró «${aBorrar.titulo}».`, 'ok', { titulo: 'Registro eliminado', clave: 'borrado' });
  cargarHistorial();
});
