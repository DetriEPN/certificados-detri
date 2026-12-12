import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

const NEGRO = rgb(0, 0, 0);
const AZUL = rgb(0x1e / 255, 0x4b / 255, 0x74 / 255);

// Firmante fijo: la imagen de su firma es parte del fondo.
const FIRMANTE = 'Dr. Diego Reinoso';
const CARGO = 'Jefe del Departamento de Electrónica, Telecomunicaciones y Redes de Información';

const fechaCorta = (iso) => iso.split('-').reverse().join('/');

// Parte un texto en líneas que quepan en el ancho dado.
function lineas(texto, fuente, tam, ancho, espaciado) {
  const medir = (t) => fuente.widthOfTextAtSize(t, tam) + espaciado * t.length;
  const out = [''];
  for (const palabra of texto.split(' ')) {
    const prueba = out.at(-1) ? `${out.at(-1)} ${palabra}` : palabra;
    if (medir(prueba) <= ancho || !out.at(-1)) out[out.length - 1] = prueba;
    else out.push(palabra);
  }
  return out;
}

export async function crearCertificado({ fondo, regular, negrita, evento, nombre, emision }) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [pagina] = await pdf.embedPdf(fondo);
  const hoja = pdf.addPage([pagina.width, pagina.height]);
  hoja.drawPage(pagina);
  const r = await pdf.embedFont(regular, { subset: true });
  const b = await pdf.embedFont(negrita, { subset: true });

  // y se mide desde el borde superior, como en la plantilla original.
  function centrado(t, y, tam, { fuente = r, cx = hoja.getWidth() / 2, ancho = 700, color = NEGRO, esp = 0, subrayar = false } = {}) {
    const medir = () => fuente.widthOfTextAtSize(t, tam) + esp * (t.length - 1);
    while (medir() > ancho && tam > 8) tam -= 0.5;
    const w = medir();
    let x = cx - w / 2;
    const base = hoja.getHeight() - y;
    if (subrayar) hoja.drawLine({ start: { x, y: base - 5 }, end: { x: x + w, y: base - 5 }, thickness: 1.5, color });
    if (!esp) return hoja.drawText(t, { x, y: base, size: tam, font: fuente, color });
    for (const letra of t) {
      hoja.drawText(letra, { x, y: base, size: tam, font: fuente, color });
      x += fuente.widthOfTextAtSize(letra, tam) + esp;
    }
  }

  function parrafo(t, y, tam, alto, opciones = {}) {
    const { fuente = r, ancho = 690, esp = 0 } = opciones;
    for (const l of lineas(t, fuente, tam, ancho, esp)) {
      centrado(l, y, tam, { ...opciones, ancho });
      y += alto;
    }
    return y;
  }

  parrafo('El Departamento de Electrónica, Telecomunicaciones y Redes de Información de la Escuela Politécnica Nacional', 167, 17, 24, { fuente: b, ancho: 480 });
  centrado('confiere el presente', 215, 15, { esp: 2.5 });
  centrado('CERTIFICADO', 250, 18, { fuente: b, esp: 1 });
  centrado(`a  ${nombre}`, 300, 30, { esp: 3.5, subrayar: true, ancho: 600 });
  centrado('Por haber participado, en calidad de ASISTENTE, en la charla', 342, 16, { esp: 0.5 });
  // Un título largo ocupa varias líneas y empuja lo que sigue.
  let y = parrafo(evento.titulo, 371, 16, 19, { fuente: b, ancho: 620 });
  const horas = Number(evento.duracion) === 1 ? 'hora' : 'horas';
  centrado(`realizada el ${fechaCorta(evento.fecha)} con una duración de ${evento.duracion} ${horas}.`, y + 9, 15, { esp: 1 });
  centrado('Quito - Ecuador', y + 38, 13, { esp: 0.8 });
  centrado(emision, y + 59, 13, { esp: 0.8 });

  centrado(FIRMANTE, 534, 14, { fuente: b, ancho: 270 });
  parrafo(CARGO, 556, 11, 13.5, { ancho: 250, esp: 0.8 });

  const cx = 743.5;
  for (const [i, t] of ['Departamento de Electrónica,', 'Telecomunicaciones y Redes', 'de Información'].entries())
    centrado(t, 130 + i * 13, 10.5, { cx, color: AZUL, ancho: 140 });

  return pdf.save();
}
