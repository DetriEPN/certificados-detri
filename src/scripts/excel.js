import ExcelJS from 'exceljs';

const normalizar = (t) =>
  String(t ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

// Las celdas pueden ser texto, hipervínculo, texto enriquecido o fórmula.
function valor(celda) {
  let v = celda.value;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (v.richText) v = v.richText.map((r) => r.text).join('');
    else if ('text' in v) v = v.text?.richText ? v.text.richText.map((r) => r.text).join('') : v.text;
    else if ('result' in v) v = v.result;
  }
  return v ?? '';
}

const texto = (celda) => String(valor(celda)).replace(/\s+/g, ' ').trim();

function fechaISO(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = String(v).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
}

export async function leerExcel(buffer) {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(buffer);
  const hoja = (nombre) => libro.worksheets.find((h) => normalizar(h.name) === nombre);
  const hEvento = hoja('evento');
  const hPart = hoja('participantes');
  if (!hEvento || !hPart) throw new Error('El archivo debe tener las hojas "Evento" y "Participantes".');

  const campos = {};
  hEvento.eachRow((fila) => (campos[normalizar(texto(fila.getCell(1)))] = valor(fila.getCell(2))));
  const evento = {
    titulo: String(campos['titulo'] ?? '').trim(),
    fecha: fechaISO(campos['fecha'] ?? ''),
    duracion: String(campos['duracion (horas)'] ?? '').trim(),
  };

  const columnas = {};
  hPart.getRow(1).eachCell((c, i) => (columnas[normalizar(texto(c))] = i));
  const faltan = ['apellidos', 'nombres', 'correo', 'asistio'].filter((c) => !columnas[c]);
  if (faltan.length) throw new Error(`Faltan columnas en "Participantes": ${faltan.join(', ')}.`);

  const participantes = [];
  const errores = [];
  const vistos = new Map();
  hPart.eachRow((fila, n) => {
    if (n === 1) return;
    const leer = (c) => texto(fila.getCell(columnas[c]));
    const p = {
      apellidos: leer('apellidos').toUpperCase(),
      nombres: leer('nombres').toUpperCase(),
      correo: leer('correo').toLowerCase(),
    };
    const asistio = normalizar(leer('asistio'));
    if (!p.apellidos && !p.nombres && !p.correo && !asistio) return;

    const fallos = [];
    if (!p.apellidos || !p.nombres) fallos.push('falta nombre o apellido');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.correo)) fallos.push('correo no válido');
    else if (vistos.has(p.correo)) fallos.push(`correo repetido (fila ${vistos.get(p.correo)})`);
    else vistos.set(p.correo, n);
    if (!['', 'si', 'no'].includes(asistio)) fallos.push('"Asistió" debe ser SI o NO');

    if (fallos.length) errores.push(`Fila ${n}: ${fallos.join('; ')}.`);
    participantes.push({ ...p, asistio: asistio === 'si' });
  });

  return { evento, participantes, errores };
}
