// Duración de una charla guardada en horas (puede ser fraccionaria) -> texto para certificados y correos.
export function textoDuracion(horas) {
  const h = Number(horas);
  if (Number.isInteger(h)) return `${h} ${h === 1 ? 'hora' : 'horas'}`;
  const total = Math.max(1, Math.round(h * 60));
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  const min = `${mm} ${mm === 1 ? 'minuto' : 'minutos'}`;
  return hh ? `${hh} ${hh === 1 ? 'hora' : 'horas'} y ${min}` : min;
}
