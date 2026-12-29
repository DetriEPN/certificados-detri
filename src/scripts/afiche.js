// Afiche 1080×1080 dibujado en canvas, con el estilo del molde del DETRI y un QR único de registro.
import QRCode from 'qrcode';
import montserratUrl from '@fontsource/montserrat/files/montserrat-latin-400-normal.woff2?url';
import montserratNegritaUrl from '@fontsource/montserrat/files/montserrat-latin-700-normal.woff2?url';

const AZUL = '#0b2252';
const ROJO = '#e8392c';
const RAYA = '#9fb0c2';
const TRAZO = '#2f86b5';
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const TAM = 1080;

let fuentes;
async function cargarFuentes() {
  fuentes ??= Promise.all([
    new FontFace('AficheR', `url(${montserratUrl})`, { weight: '400' }).load(),
    new FontFace('AficheB', `url(${montserratNegritaUrl})`, { weight: '700' }).load(),
  ]).then((fs) => fs.forEach((f) => document.fonts.add(f)));
  return fuentes;
}

const imagenes = new Map();
export function cargarImagen(url) {
  if (!imagenes.has(url)) {
    imagenes.set(url, new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error(`No se pudo cargar ${url}`));
      img.src = url;
    }));
  }
  return imagenes.get(url);
}

export const fechaLarga = (iso) => {
  const [a, m, d] = iso.split('-').map(Number);
  return `${d} de ${MESES[m - 1]} de ${a}`;
};

// Parte un texto en líneas que quepan en `ancho` con la fuente actual del contexto.
function lineas(ctx, texto, ancho) {
  const out = [''];
  for (const palabra of texto.split(/\s+/).filter(Boolean)) {
    const prueba = out.at(-1) ? `${out.at(-1)} ${palabra}` : palabra;
    if (ctx.measureText(prueba).width <= ancho || !out.at(-1)) out[out.length - 1] = prueba;
    else out.push(palabra);
  }
  return out;
}

/* ---------- Adornos ---------- */
function rayado(ctx, cx, cy, r) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.strokeStyle = RAYA;
  ctx.lineWidth = 9;
  for (let k = -TAM; k < TAM * 2; k += 19) {
    ctx.beginPath();
    ctx.moveTo(cx - r + k - TAM, cy + r);
    ctx.lineTo(cx - r + k, cy - r);
    ctx.stroke();
  }
  ctx.restore();
}

const poligono = (ctx, color, puntos) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  puntos.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fill();
};

function adornos(ctx) {
  // arriba a la izquierda
  rayado(ctx, 40, 105, 132);
  ctx.fillStyle = AZUL;
  ctx.fillRect(0, 0, 66, 124);
  // arriba a la derecha
  poligono(ctx, AZUL, [[800, 0], [1080, 0], [1080, 212], [965, 160]]);
  poligono(ctx, ROJO, [[935, 40], [1070, 0], [1080, 0], [1080, 120], [1000, 150]]);
  poligono(ctx, '#ffffff', [[1000, 150], [1080, 120], [1080, 150], [1020, 172]]);
  ctx.fillStyle = TRAZO;
  for (let x = 0; x < 8; x++) for (let y = 0; y < 4; y++) {
    ctx.beginPath();
    ctx.arc(808 + x * 18, 8 + y * 18, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  // cuadros con contorno, a la izquierda
  ctx.strokeStyle = TRAZO;
  ctx.lineWidth = 2.4;
  [[12, 302, 34], [124, 310, 52], [10, 376, 22], [52, 376, 64]].forEach(([x, y, l]) => {
    ctx.beginPath();
    ctx.roundRect(x, y, l, l, 9);
    ctx.stroke();
  });
  // abajo a la izquierda
  poligono(ctx, ROJO, [[0, 590], [46, 632], [46, 700], [0, 656]]);
  poligono(ctx, AZUL, [[0, 700], [46, 742], [218, 906], [218, 986], [122, 1080], [0, 1080]]);
  poligono(ctx, ROJO, [[0, 770], [150, 920], [150, 1000], [0, 850]]);
  poligono(ctx, '#ffffff', [[0, 850], [88, 936], [88, 1004], [0, 920]]);
  // abajo a la derecha
  rayado(ctx, 1085, 905, 135);
  ctx.fillStyle = AZUL;
  ctx.fillRect(1020, 946, 60, 134);
}

/* ---------- Iconos ---------- */
function icono(ctx, tipo, x, y) {
  ctx.save();
  ctx.strokeStyle = AZUL;
  ctx.fillStyle = AZUL;
  ctx.lineWidth = 3;
  ctx.translate(x, y);
  if (tipo === 'calendario') {
    ctx.beginPath(); ctx.roundRect(0, 6, 48, 44, 6); ctx.stroke();
    ctx.fillRect(0, 6, 48, 12);
    ctx.fillRect(10, 0, 5, 12); ctx.fillRect(33, 0, 5, 12);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) ctx.fillRect(7 + i * 10, 24 + j * 8, 6, 5);
  } else if (tipo === 'reloj') {
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(24, 24, 22, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(24, 10); ctx.lineTo(24, 25); ctx.lineTo(35, 31); ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(18, 52);
    ctx.bezierCurveTo(-6, 28, 0, 0, 18, 0);
    ctx.bezierCurveTo(36, 0, 42, 28, 18, 52);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(18, 19, 6, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}

/* ---------- Foto del ponente ---------- */
function foto(ctx, img) {
  const cx = 525, cy = 545;
  ctx.fillStyle = AZUL;
  ctx.beginPath(); ctx.arc(cx, cy, 196, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(cx, cy, 168, 0, Math.PI * 2); ctx.fill();
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, 158, 0, Math.PI * 2); ctx.clip();
  if (img) {
    const e = Math.max(316 / img.width, 316 / img.height);
    ctx.drawImage(img, cx - (img.width * e) / 2, cy - (img.height * e) / 2, img.width * e, img.height * e);
  } else {
    ctx.fillStyle = '#d9e1ec'; ctx.fillRect(cx - 160, cy - 160, 320, 320);
    ctx.fillStyle = '#9fb0c2';
    ctx.beginPath(); ctx.arc(cx, cy - 25, 56, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(cx, cy + 135, 105, 95, 0, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

/**
 * Dibuja el afiche en `canvas`.
 * d: { titulo, subtitulo, ponente, cargo, empresa, fecha (AAAA-MM-DD), hora, lugar }
 * opciones: { logoEpn, logoDetri, fotoImg, qrUrl }  — sin qrUrl se dibuja un recuadro de reserva.
 */
export async function dibujarAfiche(canvas, d, { logoEpn, logoDetri, fotoImg, qrUrl } = {}) {
  await cargarFuentes();
  canvas.width = canvas.height = TAM;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, TAM, TAM);
  ctx.textBaseline = 'alphabetic';
  adornos(ctx);

  // Logos
  if (logoEpn) ctx.drawImage(logoEpn, 222, 22, 330, 190);
  if (logoDetri) ctx.drawImage(logoDetri, 612, 30, 160, 160);

  // Título y subtítulo (se reducen si son largos)
  ctx.fillStyle = AZUL;
  ctx.textAlign = 'center';
  let tT = 24, tS = 29, bloque;
  for (;;) {
    ctx.font = `700 ${tT}px AficheB`;
    const lt = lineas(ctx, (d.titulo || 'TÍTULO DE LA CHARLA').toUpperCase(), 700);
    ctx.font = `400 ${tS}px AficheR`;
    const ls = d.subtitulo ? lineas(ctx, d.subtitulo, 640) : [];
    bloque = { lt, ls, alto: lt.length * (tT + 8) + ls.length * (tS + 8) };
    if (bloque.alto <= 122 || tT <= 15) break;
    tT -= 1; tS -= 1.2;
  }
  let y = 252;
  ctx.font = `700 ${tT}px AficheB`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '1.5px';
  for (const l of bloque.lt) { ctx.fillText(l, 540, y); y += tT + 8; }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.font = `400 ${tS}px AficheR`;
  y += 4;
  for (const l of bloque.ls) { ctx.fillText(l, 540, y); y += tS + 8; }

  foto(ctx, fotoImg);

  // Caja del ponente
  ctx.fillStyle = AZUL;
  ctx.beginPath(); ctx.roundRect(285, 670, 485, 116, 40); ctx.fill();
  ctx.fillStyle = '#fff';
  const filas = [[d.ponente || 'Nombre del ponente', '400 27px AficheR'], [d.cargo, '400 19px AficheR'], [d.empresa, '400 19px AficheR']].filter(([t]) => t);
  const alto = filas.length === 1 ? 0 : filas.length === 2 ? 14 : 8;
  let yy = 670 + 58 + (filas.length === 1 ? 9 : -((filas.length - 1) * (21 + alto)) / 2 + 9);
  for (const [t, f] of filas) {
    ctx.font = f;
    let tam = parseInt(f.split(' ')[1], 10);
    while (ctx.measureText(t).width > 440 && tam > 12) { tam -= 1; ctx.font = f.replace(/\d+px/, `${tam}px`); }
    ctx.fillText(t, 527, yy);
    yy += 21 + alto;
  }

  // Fecha, hora y lugar
  ctx.textAlign = 'left';
  ctx.fillStyle = AZUL;
  icono(ctx, 'calendario', 240, 800);
  ctx.font = '400 29px AficheR';
  ctx.fillText(d.fecha ? fechaLarga(d.fecha) : 'Fecha de la charla', 304, 842);
  icono(ctx, 'reloj', 672, 803);
  ctx.font = '400 29px AficheR';
  ctx.fillText(d.hora || '00:00', 735, 842);
  icono(ctx, 'pin', 246, 882);
  ctx.font = '400 26px AficheR';
  const ll = lineas(ctx, d.lugar || 'Lugar de la charla', 290).slice(0, 3);
  ll.forEach((l, i) => ctx.fillText(l, 326, 908 + i * 32));

  // Botón REGÍSTRATE y QR
  ctx.fillStyle = AZUL;
  ctx.fillRect(263, 952, 283, 60);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.font = '700 31px AficheB';
  ctx.fillText('REGÍSTRATE', 404, 994);

  ctx.fillStyle = '#fff';
  ctx.fillRect(627, 862, 205, 205);
  if (qrUrl) {
    const qr = document.createElement('canvas');
    await QRCode.toCanvas(qr, qrUrl, { errorCorrectionLevel: 'Q', margin: 1, width: 197, color: { dark: AZUL, light: '#ffffff' } });
    ctx.drawImage(qr, 631, 866, 197, 197);
  } else {
    ctx.strokeStyle = RAYA; ctx.lineWidth = 3; ctx.setLineDash([10, 8]);
    ctx.strokeRect(634, 869, 191, 191);
    ctx.setLineDash([]);
    ctx.fillStyle = '#7d8ea3'; ctx.font = '700 22px AficheB';
    ctx.fillText('QR único', 729.5, 960);
    ctx.font = '400 16px AficheR';
    ctx.fillText('se genera al crear', 729.5, 986);
  }
}

// QR suelto (PNG) para pegar en otro diseño.
export function qrComoPng(url) {
  return QRCode.toDataURL(url, { errorCorrectionLevel: 'Q', margin: 2, width: 640, color: { dark: '#000000', light: '#ffffff' } });
}
