// Avisos emergentes con temática de redes: cada mensaje es un "enlace" con su LED, su cable y un paquete.
//   info   (TX)   transmitiendo: el paquete viaja sin parar; admite barra de progreso.
//   ok     (ACK)  entregado: el paquete llega y el LED queda verde.
//   aviso  (WARN) congestión: el paquete tropieza.
//   error  (ERR)  paquete perdido: el cable está cortado y salta una chispa.
const ROTULO = { info: 'TX', ok: 'ACK', aviso: 'WARN', error: 'ERR' };
const TITULO = {
  info: 'Transmitiendo',
  ok: 'Paquete entregado',
  aviso: 'Congestión en el enlace',
  error: 'Paquete perdido',
};
const DURACION = { info: 0, ok: 7000, aviso: 11000, error: 0 }; // 0 = se queda hasta cerrarlo

let contenedor;
const activos = new Map(); // clave -> { el, temporizador }

function asegurarContenedor() {
  if (contenedor) return contenedor;
  contenedor = Object.assign(document.createElement('div'), { className: 'avisos' });
  contenedor.setAttribute('aria-live', 'polite');
  contenedor.setAttribute('popover', 'manual'); // capa superior: se ve también sobre los cuadros de diálogo
  document.body.append(contenedor);
  return contenedor;
}

function crear() {
  const el = document.createElement('div');
  el.innerHTML = `
    <div class="aviso-cabecera">
      <span class="aviso-led" aria-hidden="true"></span>
      <strong class="aviso-rotulo"></strong>
      <span class="aviso-titulo"></span>
      <button type="button" class="aviso-cerrar" aria-label="Cerrar aviso">×</button>
    </div>
    <p class="aviso-texto"></p>
    <div class="aviso-cable" aria-hidden="true"><i class="aviso-paquete"></i></div>
    <div class="aviso-barra" aria-hidden="true" hidden><i></i></div>`;
  return el;
}

export function cerrarAviso(clave) {
  const a = activos.get(clave);
  if (!a) return;
  activos.delete(clave);
  clearTimeout(a.temporizador);
  a.el.classList.add('saliendo');
  const quitar = () => a.el.remove();
  a.el.addEventListener('animationend', quitar, { once: true });
  setTimeout(quitar, 600); // por si las animaciones están desactivadas
}

/**
 * Muestra un aviso. Si ya hay uno con la misma `clave`, lo actualiza en su sitio
 * (así un "Transmitiendo…" se convierte en "Paquete entregado" sin saltar).
 * progreso: número de 0 a 1 para mostrar la barra.
 */
export function avisar(texto, tipo = 'info', { titulo, clave, progreso, ms } = {}) {
  clave ??= `${tipo}:${texto}`;
  let a = activos.get(clave);
  if (!a) {
    a = { el: crear(), temporizador: 0 };
    a.el.querySelector('.aviso-cerrar').addEventListener('click', () => cerrarAviso(clave));
    activos.set(clave, a);
    asegurarContenedor().append(a.el);
    // Solo al crear un aviso: si hay un diálogo abierto se vuelve a abrir el contenedor para quedar encima.
    // (Hacerlo en cada actualización de progreso reiniciaría las animaciones.)
    try {
      if (!contenedor.matches(':popover-open') || document.querySelector('dialog[open]')) {
        try { contenedor.hidePopover(); } catch { /* ya estaba cerrado */ }
        contenedor.showPopover();
      }
    } catch { /* navegador sin popover */ }
  }
  const { el } = a;
  el.className = `aviso aviso-${tipo}`;
  el.setAttribute('role', tipo === 'error' ? 'alert' : 'status');
  el.querySelector('.aviso-rotulo').textContent = ROTULO[tipo];
  el.querySelector('.aviso-titulo').textContent = titulo ?? TITULO[tipo];
  el.querySelector('.aviso-texto').textContent = texto;
  const barra = el.querySelector('.aviso-barra');
  barra.hidden = progreso == null;
  if (progreso != null) barra.firstElementChild.style.width = `${Math.round(Math.min(Math.max(progreso, 0), 1) * 100)}%`;
  // Reinicia la animación del cable al cambiar de tipo.
  const cable = el.querySelector('.aviso-cable');
  cable.replaceWith(cable.cloneNode(true));

  clearTimeout(a.temporizador);
  const dur = ms ?? DURACION[tipo];
  if (dur) a.temporizador = setTimeout(() => cerrarAviso(clave), dur);
  return clave;
}

// Pregunta con el mismo estilo de red. Devuelve true/false.
export function confirmarRed(texto, { titulo = 'Confirmar transmisión', si = 'Continuar', no = 'Cancelar' } = {}) {
  const dlg = document.querySelector('#pregunta');
  dlg.querySelector('.pregunta-titulo').textContent = titulo;
  dlg.querySelector('.pregunta-texto').textContent = texto;
  dlg.querySelector('button[value="si"]').textContent = si;
  dlg.querySelector('button[value="no"]').textContent = no;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((res) => dlg.addEventListener('close', () => res(dlg.returnValue === 'si'), { once: true }));
}
