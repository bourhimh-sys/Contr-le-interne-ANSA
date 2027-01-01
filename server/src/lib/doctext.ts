// =====================================================================
// Étape A — Lecture d'un PDF : couche texte quand elle est exploitable, OCR sinon (page par page).
// Coordonnées normalisées en points, origine en haut à gauche, page redressée (rotation détectée).
// Fonctionne côté serveur (Node) et dans la version autonome (navigateur) : le rendu et l'OCR
// sont fournis par une « plateforme » enregistrée au démarrage (platform-node.ts / standalone).
// =====================================================================
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

(globalThis as any).pdfjsWorker = pdfjsWorker;

export interface OcrWord { text: string; conf: number; x0: number; y0: number; x1: number; y1: number }
export interface OcrEngine { recognize(canvas: any, opts?: { psm?: string }): Promise<{ words: OcrWord[]; confidence: number }> }
export interface Platform { createCanvas(w: number, h: number): any; ocr: OcrEngine | null }

let platform: Platform | null = null;
export function setPlatform(p: Platform) { platform = p; }
export function ocrAvailable() { return !!platform?.ocr; }

export interface DocItem { x: number; top: number; w: number; h: number; s: string; conf: number }
export interface DocPage {
  page: number; width: number; height: number; method: 'texte' | 'ocr' | 'vide'; rotation: number;
  confidence: number; items: DocItem[]; chars: number; warnings: string[];
}
export interface DocText { pages: DocPage[]; numPages: number; method: 'texte' | 'ocr' | 'mixte' | 'vide'; warnings: string[]; ocrAvailable: boolean }

const OCR_SCALE = 3;          // ≈ 216 dpi
const MAX_SIDE = 4200;        // limite de taille d'image pour l'OCR

/** Couche texte exploitable ? (suffisamment de caractères lisibles, peu de caractères de remplacement) */
export function textLayerUsable(items: { s: string }[]) {
  const txt = items.map((i) => i.s).join('');
  const good = (txt.match(/[\p{L}\p{N}]/gu) ?? []).length;
  const bad = (txt.match(/[�-\u0000-\u0008]/g) ?? []).length;
  return { good, usable: good >= 25 && bad / Math.max(1, good + bad) < 0.15 };
}

function rotatePoint(x: number, y: number, deg: number): [number, number] {
  const r = (deg * Math.PI) / 180; const c = Math.cos(r), s = Math.sin(r);
  return [x * c + y * s, -x * s + y * c];
}

async function textLayer(page: any): Promise<{ items: DocItem[]; width: number; height: number; rotation: number; skipped: number }> {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const raw = (tc.items as any[]).filter((i) => typeof i.str === 'string' && i.str.trim()).map((i) => {
    const m = pdfjs.Util.transform(vp.transform, i.transform);
    const angle = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    return { s: i.str as string, e: m[4], f: m[5], fh: Math.hypot(m[2], m[3]) || 8, w: i.width ?? i.str.length * 4, angle };
  });
  // Orientation dominante (pondérée par le nombre de caractères)
  const votes = new Map<number, number>();
  for (const r of raw) { const q = ((Math.round(r.angle / 90) * 90) % 360 + 360) % 360; votes.set(q, (votes.get(q) ?? 0) + r.s.length); }
  const rotation = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const corners = [[0, 0], [vp.width, 0], [0, vp.height], [vp.width, vp.height]].map(([x, y]) => rotatePoint(x, y, rotation));
  const minX = Math.min(...corners.map((c) => c[0])), minY = Math.min(...corners.map((c) => c[1]));
  let skipped = 0;
  const items: DocItem[] = [];
  for (const r of raw) {
    const diff = Math.abs((((r.angle - rotation) % 360) + 540) % 360 - 180);
    if (diff > 20) { skipped++; continue; }            // texte incliné (tampon, filigrane)
    const [x, y] = rotatePoint(r.e, r.f, rotation);
    items.push({ x: x - minX, top: y - minY - r.fh * 0.8, w: r.w, h: r.fh, s: r.s, conf: 0.97 });
  }
  const swap = rotation === 90 || rotation === 270;
  return { items, width: swap ? vp.height : vp.width, height: swap ? vp.width : vp.height, rotation, skipped };
}

function rotatedCanvas(src: any, deg: number) {
  if (!deg) return src;
  const swap = deg === 90 || deg === 270;
  const c = platform!.createCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2); ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

async function ocrPage(page: any, onProgress?: (s: string) => void): Promise<{ items: DocItem[]; width: number; height: number; rotation: number; confidence: number; words: number }> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(OCR_SCALE, MAX_SIDE / Math.max(base.width, base.height));
  const vp = page.getViewport({ scale });
  const canvas = platform!.createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, canvas } as any).promise;
  (globalThis as any).__ocrDebug?.(canvas);
  const quality = (r: { words: OcrWord[]; confidence: number }) => {
    // mots lisibles ET horizontaux : Tesseract sait lire du texte vertical, mais la mise en page doit être redressée
    const good = r.words.filter((w) => w.conf >= 60 && /[\p{L}\p{N}]{3,}/u.test(w.text) && (w.x1 - w.x0) > (w.y1 - w.y0)).length;
    return good * (r.confidence / 100);
  };
  let best: { rot: number; r: { words: OcrWord[]; confidence: number } } | null = null;
  for (const rot of [0, 90, 270, 180]) {
    onProgress?.(rot ? `Recherche de l'orientation (${rot}°)…` : 'Reconnaissance du texte (OCR)…');
    const r = await platform!.ocr!.recognize(rotatedCanvas(canvas, rot));
    if (!best || quality(r) > quality(best.r)) best = { rot, r };
    // Orientation normale satisfaisante : inutile d'essayer les autres
    if (rot === 0 && r.confidence >= 65 && quality(r) >= 25 * 0.65 && quality(r) >= r.words.filter((w) => w.conf >= 60 && /[\p{L}\p{N}]{3,}/u.test(w.text)).length * 0.6 * (r.confidence / 100)) break;
    if (rot !== 0 && best.rot === rot && best.r.confidence >= 70) break;
  }
  const { rot } = best!; let r = best!.r;
  // Second passage en mode « texte épars » : l'analyse de mise en page de Tesseract ignore parfois des lignes entières
  // de tableaux (grilles, lignes alternées). Les mots retrouvés uniquement par ce passage sont ajoutés (sans doublon).
  onProgress?.('Lecture complémentaire des tableaux (OCR)…');
  const sparse = await platform!.ocr!.recognize(rotatedCanvas(canvas, rot), { psm: '11' });
  const overlap = (a: OcrWord, b: OcrWord) => {
    const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)), iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    return (ix * iy) / Math.max(1, Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0)));
  };
  const extra = sparse.words.filter((w) => w.text.trim() && w.conf >= 30 && !r.words.some((x) => overlap(x, w) > 0.3));
  if (extra.length) r = { words: [...r.words, ...extra], confidence: r.confidence };
  const items: DocItem[] = r.words.filter((w) => w.text.trim() && w.conf >= 10).map((w) => ({
    x: w.x0 / scale, top: w.y0 / scale, w: (w.x1 - w.x0) / scale, h: (w.y1 - w.y0) / scale, s: w.text.trim(), conf: Math.max(0, Math.min(1, w.conf / 100)),
  }));
  const swap = rot === 90 || rot === 270;
  return { items, width: swap ? base.height : base.width, height: swap ? base.width : base.height, rotation: rot, confidence: r.confidence / 100, words: items.length };
}

export async function readPdf(data: Uint8Array, opts: { forceOcr?: boolean; maxPages?: number; onProgress?: (s: string) => void } = {}): Promise<DocText> {
  const task = pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 } as any);
  const doc = await task.promise;
  const pages: DocPage[] = []; const warnings: string[] = [];
  const max = Math.min(doc.numPages, opts.maxPages ?? 30);
  if (doc.numPages > max) warnings.push(`Document de ${doc.numPages} pages : seules les ${max} premières ont été lues.`);
  try {
    for (let p = 1; p <= max; p++) {
      opts.onProgress?.(`Lecture de la page ${p}/${max}…`);
      const page = await doc.getPage(p);
      const t = await textLayer(page);
      const u = textLayerUsable(t.items);
      const pw: string[] = [];
      if (t.skipped) pw.push(`${t.skipped} fragment(s) de texte incliné ignoré(s) (tampon ou filigrane).`);
      if (t.rotation) pw.push(`Page orientée à ${t.rotation}° : redressée pour la lecture.`);
      if (u.usable && !opts.forceOcr) {
        pages.push({ page: p, width: t.width, height: t.height, method: 'texte', rotation: t.rotation, confidence: 0.97, items: t.items, chars: u.good, warnings: pw });
        continue;
      }
      if (!platform?.ocr) {
        pages.push({ page: p, width: t.width, height: t.height, method: u.good ? 'texte' : 'vide', rotation: t.rotation, confidence: u.good ? 0.5 : 0, items: t.items, chars: u.good,
          warnings: [...pw, 'Page sans texte exploitable et OCR indisponible : saisie manuelle nécessaire.'] });
        continue;
      }
      const o = await ocrPage(page, opts.onProgress);
      const ow: string[] = [];
      if (o.rotation) ow.push(`Page numérisée tournée de ${o.rotation}° : orientation corrigée automatiquement.`);
      if (o.words < 10) ow.push('Page vide ou illisible : aucun texte reconnu.');
      else if (o.confidence < 0.6) ow.push(`Page peu lisible (confiance OCR ${Math.round(o.confidence * 100)} %) : vérifier attentivement.`);
      pages.push({ page: p, width: o.width, height: o.height, method: o.words < 10 ? 'vide' : 'ocr', rotation: o.rotation, confidence: o.confidence, items: o.items, chars: o.items.reduce((s, i) => s + i.s.length, 0), warnings: ow });
    }
  } finally { await task.destroy(); }
  const kinds = new Set(pages.map((p) => p.method));
  const method = kinds.size === 1 ? [...kinds][0] : kinds.has('ocr') && kinds.has('texte') ? 'mixte' : kinds.has('ocr') ? 'ocr' : kinds.has('texte') ? 'texte' : 'vide';
  return { pages, numPages: doc.numPages, method: method as DocText['method'], warnings, ocrAvailable: !!platform?.ocr };
}

// ------------------------------------------------------------ Lignes et cellules
export interface Cell { x0: number; x1: number; text: string; conf: number }
export interface Line { page: number; top: number; h: number; cells: Cell[]; text: string; conf: number; method: 'texte' | 'ocr'; words: Cell[] }

/** Regroupe les fragments d'une page en lignes (recouvrement vertical) puis en cellules (écarts horizontaux). */
export function pageLines(p: DocPage): Line[] {
  const items = [...p.items].sort((a, b) => a.top - b.top || a.x - b.x);
  const rows: { top: number; bottom: number; items: DocItem[] }[] = [];
  for (const it of items) {
    const c = it.top + it.h / 2;
    const r = rows.find((x) => c >= x.top - 1 && c <= x.bottom + 1 && Math.abs((x.top + x.bottom) / 2 - c) <= Math.max(3, it.h * 0.55));
    if (r) { r.items.push(it); r.top = Math.min(r.top, it.top); r.bottom = Math.max(r.bottom, it.top + it.h); }
    else rows.push({ top: it.top, bottom: it.top + it.h, items: [it] });
  }
  const method: 'texte' | 'ocr' = p.method === 'ocr' ? 'ocr' : 'texte';
  return rows.sort((a, b) => a.top - b.top).map((r) => {
    const its = r.items.sort((a, b) => a.x - b.x);
    const hMed = its.map((i) => i.h).sort((a, b) => a - b)[Math.floor(its.length / 2)] || 8;
    const cells: Cell[] = [];
    for (const it of its) {
      const last = cells[cells.length - 1];
      const gap = last ? it.x - last.x1 : Infinity;
      if (last && gap <= Math.max(3, hMed * (method === 'ocr' ? 0.9 : 0.6))) {
        last.text += (gap > 0.8 ? ' ' : '') + it.s; last.x1 = Math.max(last.x1, it.x + it.w); last.conf = Math.min(last.conf, it.conf);
      } else cells.push({ x0: it.x, x1: it.x + it.w, text: it.s, conf: it.conf });
    }
    for (const c of cells) c.text = c.text.replace(/\s+/g, ' ').trim();
    const conf = cells.reduce((s, c) => s + c.conf * c.text.length, 0) / Math.max(1, cells.reduce((s, c) => s + c.text.length, 0));
    return { page: p.page, top: r.top, h: hMed, cells: cells.filter((c) => c.text), text: cells.map((c) => c.text).join('  '), conf, method, words: its.map((i) => ({ x0: i.x, x1: i.x + i.w, text: i.s.trim(), conf: i.conf })).filter((w) => w.text) };
  }).filter((l) => l.cells.length);
}
