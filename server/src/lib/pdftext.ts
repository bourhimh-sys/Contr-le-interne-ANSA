// Extraction du texte d'un PDF avec la position de chaque fragment (nécessaire pour les feuilles de match en deux colonnes).
// Fonctionne à l'identique côté serveur (Node) et dans la version HTML autonome (navigateur).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

// Le traitement s'exécute dans le fil principal (pas de fichier « worker » séparé à charger)
(globalThis as any).pdfjsWorker = pdfjsWorker;

export interface TextItem { x: number; y: number; w: number; s: string }
export interface TextLine { page: number; y: number; items: TextItem[]; text: string }
export interface PdfText { lines: TextLine[]; pageWidth: number; pages: number; chars: number }

/** Regroupe les fragments par ligne (même ordonnée à ±3 pt), triés de gauche à droite. */
export function groupLines(page: number, items: TextItem[]): TextLine[] {
  const sorted = items.filter((i) => i.s.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: TextLine[] = [];
  for (const it of sorted) {
    const l = lines.find((x) => Math.abs(x.y - it.y) <= 3);
    if (l) l.items.push(it); else lines.push({ page, y: it.y, items: [it], text: '' });
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    let t = ''; let end = -Infinity;
    for (const it of l.items) { t += (t && it.x - end > 1.5 ? ' ' : '') + it.s; end = it.x + it.w; }
    l.text = t.replace(/\s+/g, ' ').trim();
  }
  return lines.sort((a, b) => b.y - a.y);
}

export async function pdfLines(data: Uint8Array): Promise<PdfText> {
  const task = pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 } as any);
  const doc = await task.promise;
  const out: TextLine[] = []; let pageWidth = 595; let chars = 0;
  try {
    for (let p = 1; p <= Math.min(doc.numPages, 6); p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      if (p === 1) pageWidth = vp.width;
      const tc = await page.getTextContent();
      const items: TextItem[] = (tc.items as any[]).filter((i) => typeof i.str === 'string').map((i) => ({ x: i.transform[4], y: i.transform[5], w: i.width ?? 0, s: i.str }));
      chars += items.reduce((s, i) => s + i.s.trim().length, 0);
      out.push(...groupLines(p, items));
    }
  } finally { await task.destroy(); }
  return { lines: out, pageWidth, pages: doc.numPages, chars };
}
