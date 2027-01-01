// Plateforme serveur : rendu des pages (canvas) et OCR (tesseract.js, modèle français local, hors ligne).
import path from 'node:path';
import { createRequire } from 'node:module';
import { createCanvas } from '@napi-rs/canvas';
import { createWorker, Worker } from 'tesseract.js';
import { setPlatform, OcrWord } from './doctext.js';

const require = createRequire(import.meta.url);
const LANG_DIR = path.join(path.dirname(require.resolve('@tesseract.js-data/fra/package.json')), '4.0.0_best_int');

let worker: Promise<Worker> | null = null;
let queue: Promise<any> = Promise.resolve();
async function getWorker() {
  worker ??= (async () => {
    const w = await createWorker('fra', 1, { langPath: LANG_DIR, gzip: true, cacheMethod: 'none' } as any);
    await w.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '216' } as any);
    return w;
  })();
  return worker;
}

export function flattenWords(data: any): OcrWord[] {
  const out: OcrWord[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const w of l.words ?? [])
    out.push({ text: w.text, conf: w.confidence, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
  return out;
}

setPlatform({
  createCanvas: (w, h) => createCanvas(w, h),
  ocr: {
    // Les reconnaissances sont sérialisées (un seul moteur partagé)
    recognize: (canvas: any, opts?: { psm?: string }) => {
      const run = queue.then(async () => {
        const w = await getWorker();
        await w.setParameters({ tessedit_pageseg_mode: (opts?.psm ?? '3') as any });
        const r: any = await w.recognize(canvas.toBuffer('image/png'), {}, { blocks: true } as any);
        return { words: flattenWords(r.data), confidence: r.data.confidence ?? 0 };
      });
      queue = run.catch(() => null);
      return run;
    },
  },
});

export async function shutdownOcr() { if (worker) { const w = await worker; await w.terminate(); worker = null; } }
