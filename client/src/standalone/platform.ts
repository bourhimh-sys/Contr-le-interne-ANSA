// Plateforme navigateur pour la lecture des documents : rendu des pages (canvas) et OCR français hors ligne.
// Le moteur Tesseract (WebAssembly) et le modèle français sont embarqués dans le fichier et ne sont décompressés
// qu'à la première lecture d'un document scanné.
import { setPlatform, type OcrWord } from '../../../server/src/lib/doctext';

async function gunzipB64(b64: string): Promise<Uint8Array> {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

let worker: Promise<any> | null = null; let queue: Promise<any> = Promise.resolve();
async function getWorker() {
  if (!worker) {
    const start = createOcrWorker();
    worker = Promise.race([start, new Promise((_, rej) => setTimeout(() => rej(new Error('Le moteur OCR n’a pas pu démarrer dans ce navigateur.')), 120_000))]);
    worker.catch(() => { worker = null; });
  }
  return worker;
}
async function createOcrWorker() {
  {
    const [{ default: workerB64 }, { default: coreB64 }, { default: langB64 }, T] = await Promise.all([
      import('./gen/tesseract-worker.js.gz.b64?raw'), import('./gen/tesseract-core.js.gz.b64?raw'), import('./gen/fra.traineddata.gz.b64?raw'), import('tesseract.js'),
    ]);
    const dec = new TextDecoder();
    const [workerSrc, coreSrc] = await Promise.all([gunzipB64(workerB64), gunzipB64(coreB64)]);
    // Script du worker : modèle français servi depuis la mémoire + moteur Tesseract déjà défini (aucun téléchargement)
    const prelude = `const __langB64=${JSON.stringify(langB64)};const __f=self.fetch?self.fetch.bind(self):null;self.fetch=(u,...a)=>{if(String(u).includes('fra.traineddata')){const b=atob(__langB64),x=new Uint8Array(b.length);for(let i=0;i<b.length;i++)x[i]=b.charCodeAt(i);return Promise.resolve(new Response(x));}return __f?__f(u,...a):Promise.reject(new Error('Réseau indisponible'));};\n`;
    const blob = new Blob([prelude, dec.decode(coreSrc), '\n;self.TesseractCore=typeof TesseractCore!=="undefined"?TesseractCore:self.TesseractCore;\n', dec.decode(workerSrc)], { type: 'text/javascript' });
    const createWorker = (T as any).createWorker ?? (T as any).default?.createWorker;
    const w = await createWorker('fra', 1, { langPath: 'https://local.invalid/lang',  workerPath: URL.createObjectURL(blob), workerBlobURL: false, gzip: true, cacheMethod: 'none', corePath: 'https://local.invalid/core' });
    await w.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '216' });
    return w;
  }
}
function flattenWords(data: any): OcrWord[] {
  const out: OcrWord[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const w of l.words ?? [])
    out.push({ text: w.text, conf: w.confidence, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
  return out;
}
setPlatform({
  createCanvas: (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
  ocr: {
    recognize: (canvas: any, opts?: { psm?: string }) => {
      const run = queue.then(async () => { const w = await getWorker(); await w.setParameters({ tessedit_pageseg_mode: opts?.psm ?? '3' }); const r: any = await w.recognize(canvas, {}, { blocks: true }); return { words: flattenWords(r.data), confidence: r.data.confidence ?? 0 }; });
      queue = run.catch(() => null); return run;
    },
  },
});
