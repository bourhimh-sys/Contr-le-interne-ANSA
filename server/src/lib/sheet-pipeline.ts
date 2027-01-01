// Pipeline complet de lecture d'une feuille de match : document (texte ou OCR) → extraction structurée.
import { readPdf, type DocText } from './doctext.js';
import { extractSheet, type XSheet } from './sheet-extract.js';
import { isFrmfSheet, parseFrmfSheet } from './frmf-sheet.js';

export interface ExtractOptions { forceOcr?: boolean; onProgress?: (msg: string) => void }
export interface Extraction { doc: Omit<DocText, 'pages'> & { pages: { page: number; method: string; rotation: number; confidence: number; chars: number; warnings: string[] }[] }; sheet: XSheet; quality: number }

export async function extractFromPdf(data: Uint8Array, opts: ExtractOptions = {}): Promise<Extraction> {
  const doc = await readPdf(data, { forceOcr: opts.forceOcr, onProgress: opts.onProgress });
  // Feuille électronique FRMF : lecture dédiée à ce modèle ; sinon lecture générique
  const sheet = isFrmfSheet(doc) ? parseFrmfSheet(doc) : extractSheet(doc);
  sheet.warnings.unshift(...doc.warnings, ...doc.pages.flatMap((p) => p.warnings.map((w) => (doc.numPages > 1 ? `Page ${p.page} : ${w}` : w))));
  const conf = doc.pages.length ? doc.pages.reduce((s, p) => s + p.confidence, 0) / doc.pages.length : 0;
  const quality = Math.round(conf * 100) / 100;
  return {
    doc: { ...doc, pages: doc.pages.map((p) => ({ page: p.page, method: p.method, rotation: p.rotation, confidence: p.confidence, chars: p.chars, warnings: p.warnings })) },
    sheet, quality,
  };
}
