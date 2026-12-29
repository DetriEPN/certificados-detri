// Respaldo de una charla: ZIP con todos los certificados y el Excel de participantes.
import { zipSync } from 'fflate';

export const nombreSeguro = (t) =>
  String(t ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, ' ') || 'sin nombre';

// Excel con los datos de registro y el estado de cada envío. `j` es la respuesta de GET /charla/:id.
export async function excelDe(j) {
  const { default: ExcelJS } = await import('exceljs');
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet('Participantes');
  hoja.addRow(['Apellidos', 'Nombres', 'Correo', 'Entidad', 'Semestre', 'Qué le llamó la atención', 'Origen', 'Asistió', 'Estado del envío', 'Enviado en', 'Error']);
  hoja.getRow(1).font = { bold: true };
  const origen = { registro: 'Formulario', manual: 'Agregado a mano', excel: 'Excel' };
  for (const p of j.participantes) {
    hoja.addRow([p.apellidos, p.nombres, p.correo, p.entidad ?? '', p.semestre ?? '', p.interes ?? '', origen[p.origen] ?? p.origen,
      p.asistio ? 'SI' : 'NO', p.estado, p.enviadoEn ?? '', p.error ?? '']);
  }
  hoja.columns.forEach((c, i) => (c.width = [22, 22, 32, 26, 10, 45, 16, 9, 16, 20, 40][i]));
  return new Uint8Array(await libro.xlsx.writeBuffer());
}

/**
 * Arma el ZIP. `crear(participante)` debe devolver los bytes del PDF; se usa la fecha de emisión guardada
 * para que los certificados salgan idénticos a los que se enviaron.
 */
export async function construirRespaldo(j, crear, progreso = () => {}) {
  const archivos = {};
  const usados = new Map();
  const asistentes = j.participantes.filter((p) => p.asistio);
  for (const [i, p] of asistentes.entries()) {
    progreso(i, asistentes.length);
    const base = nombreSeguro(`${p.apellidos} ${p.nombres}`);
    const n = (usados.get(base) ?? 0) + 1;
    usados.set(base, n);
    archivos[`Certificados/${base}${n > 1 ? ` (${n})` : ''}.pdf`] = new Uint8Array(await crear(p));
  }
  archivos['Lista de participantes.xlsx'] = await excelDe(j);
  return zipSync(archivos, { level: 6 });
}

export function descargar(bytes, nombre, tipo) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes], { type: tipo })), download: nombre });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
