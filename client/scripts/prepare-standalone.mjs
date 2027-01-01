// Prépare les ressources PGlite compressées (gzip + base64) embarquées dans le fichier HTML autonome.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
const src = path.resolve('node_modules/@electric-sql/pglite/dist');
const out = path.resolve('src/standalone/gen');
fs.mkdirSync(out, { recursive: true });
for (const f of ['pglite.wasm', 'pglite.data', 'initdb.wasm']) {
  const gz = zlib.gzipSync(fs.readFileSync(path.join(src, f)), { level: 9 });
  fs.writeFileSync(path.join(out, `${f}.gz.b64`), gz.toString('base64'));
  console.log(`${f} : ${(gz.length / 1e6).toFixed(2)} Mo compressés`);
}

// OCR : moteur Tesseract (WebAssembly embarqué), script du worker et modèle français (déjà compressé)
const req = (p) => path.resolve('../server/node_modules', p);
for (const [from, to] of [['tesseract.js/dist/worker.min.js', 'tesseract-worker.js'], ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core.js']]) {
  const gz = zlib.gzipSync(fs.readFileSync(req(from)), { level: 9 });
  fs.writeFileSync(path.join(out, `${to}.gz.b64`), gz.toString('base64'));
  console.log(`${to} : ${(gz.length / 1e6).toFixed(2)} Mo compressés`);
}
fs.writeFileSync(path.join(out, 'fra.traineddata.gz.b64'), fs.readFileSync(req('@tesseract.js-data/fra/4.0.0_best_int/fra.traineddata.gz')).toString('base64'));
