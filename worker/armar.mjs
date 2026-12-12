// Genera docs/worker-desplegable.js: el Worker con el fondo (firma incluida) ya insertado.
// Ese archivo NO va al repositorio. Se pega en el editor de Cloudflare.
import { readFileSync, writeFileSync } from 'node:fs';
const aqui = new URL('.', import.meta.url);
const codigo = readFileSync(new URL('src/index.js', aqui), 'utf8');
const fondo = readFileSync(new URL('../../docs/fondo.b64.txt', aqui), 'utf8').trim();
if (!codigo.includes('__FONDO_B64__')) throw new Error('Falta el marcador __FONDO_B64__');
writeFileSync(new URL('../../docs/worker-desplegable.js', aqui), codigo.replace('__FONDO_B64__', fondo));
console.log('Listo: docs/worker-desplegable.js');
