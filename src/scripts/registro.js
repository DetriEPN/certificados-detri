// Página pública de registro. No importa nada de la administración: solo habla con las rutas públicas del Worker.
import { avisar } from './avisos.js';

const $ = (s) => document.querySelector(s);
const url = (document.body.dataset.worker ?? '').replace(/\/+$/, '');
const token = new URLSearchParams(location.search).get('t') ?? '';
const fecha = (iso) => iso.split('-').reverse().join('/');

function mostrar(texto) {
  $('#formulario').hidden = true;
  $('#estado').hidden = false;
  $('#mensaje').textContent = texto;
}

async function iniciar() {
  if (!url || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return mostrar('Este enlace de registro no es válido. Escanea de nuevo el código QR del afiche.');
  let j;
  try {
    j = await (await fetch(`${url}/registro/${token}`)).json();
  } catch {
    return mostrar('No se pudo conectar. Revisa tu conexión a internet e inténtalo de nuevo.');
  }
  if (!j.ok) return mostrar('Este enlace de registro no es válido. Escanea de nuevo el código QR del afiche.');
  const c = j.charla;
  $('#titulo').textContent = c.titulo;
  $('#detalle').textContent = [fecha(c.fecha), c.hora, c.lugar].filter(Boolean).join(' · ');
  if (!j.abierto) return mostrar(`El registro a «${c.titulo}» ya cerró porque la charla comenzó.`);
  $('#estado').hidden = true;
  $('#formulario').hidden = false;
}

$('#formulario').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.currentTarget);
  const cuerpo = Object.fromEntries(f);
  cuerpo.consentimiento = f.get('consentimiento') === 'on';
  $('#enviar').disabled = true;
  try {
    const r = await fetch(`${url}/registro/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    const j = await r.json();
    if (j.ok) return mostrar('¡Listo! Tu registro quedó guardado. Te esperamos en la charla.');
    const motivo = {
      registro_cerrado: ['El registro ya cerró porque la charla comenzó.', 'Registro cerrado'],
      demasiados_intentos: ['Hiciste demasiados intentos seguidos. Espera unos minutos.', 'Límite de intentos'],
      registro_lleno: ['Se alcanzó el máximo de registros de esta charla.', 'Cupo completo'],
      datos_invalidos: ['Revisa los datos: hay campos vacíos o con formato incorrecto.', 'Datos incompletos'],
    }[j.error] ?? ['No se pudo guardar tu registro. Inténtalo de nuevo.', 'Registro fallido'];
    avisar(motivo[0], r.status === 400 ? 'aviso' : 'error', { titulo: motivo[1], clave: 'registro' });
    if (j.error === 'registro_cerrado') mostrar(motivo[0]);
  } catch {
    avisar('No se pudo conectar. Revisa tu conexión e inténtalo de nuevo.', 'error', { titulo: 'Sin respuesta', clave: 'registro' });
  } finally {
    $('#enviar').disabled = false;
  }
});

iniciar();
