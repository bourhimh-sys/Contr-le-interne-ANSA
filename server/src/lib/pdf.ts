// Mise en page commune des documents PDF : en-tête avec le logo du club, sections, tableaux, pied de page numéroté.
// Utilisé par les états PDF, le rapport mensuel et les reçus de l'école (serveur et version autonome).
import PDFDocument from 'pdfkit';
import { one } from '../db/index.js';
import { pdfFonts } from './fonts.js';
import { officialLogo } from './official-logo.js';

export interface Brand { name: string; short_name?: string | null; address?: string | null; phone?: string | null; email?: string | null; is_demo?: boolean; logo: Buffer | null }

export async function clubBrand(clubId: number): Promise<Brand> {
  const c = await one<any>('SELECT name, short_name, address, phone, email, is_demo FROM clubs WHERE id=$1', [clubId]);
  const l = await one<any>('SELECT data_b64 FROM club_logos WHERE club_id=$1', [clubId]);
  return { ...c, logo: l ? Buffer.from(l.data_b64, 'base64') : c?.is_demo ? null : officialLogo() };
}

/** Dessine le logo dans le cadre donné ; ne fait rien si le club n'a pas de logo ou si l'image est illisible. */
// L'image est ouverte une seule fois par document puis réutilisée sur chaque page (fichier PDF léger).
const opened = new WeakMap<any, any>();
export function drawLogo(doc: any, logo: Buffer | null, x: number, y: number, w: number, h: number) {
  if (!logo) return false;
  try {
    let img = opened.get(doc); if (!img) { img = doc.openImage(logo); opened.set(doc, img); }
    doc.image(img, x, y, { fit: [w, h], align: 'center', valign: 'center' }); return true;
  } catch { return false; }
}

export const GREEN = '#1f3a2e';
export const MUTED = '#5b6660';
export const madPdf = (c: number | null | undefined) => (c == null ? '—' : new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(c) / 100).replace(/[  ]/g, ' ') + ' MAD');
export const numPdf = (v: number | null | undefined, unit = '') => (v == null ? '—' : new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(Number(v)).replace(/[  ]/g, ' ') + (unit ? ` ${unit}` : ''));
export const dfrPdf = (d: any) => { if (!d) return '—'; const s = typeof d === 'string' ? d : new Date(d).toISOString(); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; };

export type Col = { h: string; w: number; align?: 'left' | 'right' | 'center' };

export function createPdf(o: { brand: Brand; title: string; subtitle?: string; author?: string; footer?: string }) {
  const F = pdfFonts();
  const doc: any = new PDFDocument({ font: F.regular as any, size: 'A4', margins: { top: 50, bottom: 55, left: 40, right: 40 }, bufferPages: true, info: { Title: `${o.title} — ${o.brand.name}`, Author: o.author ?? o.brand.name } });
  doc.registerFont('R', F.regular as any); doc.registerFont('B', F.bold as any);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const X = 40; const W = () => doc.page.width - 80;
  let current = o.title;

  // Bandeau des pages suivantes : petit logo, nom du club, titre de l'état en cours
  const smallHeader = () => {
    const y = 18; const has = drawLogo(doc, o.brand.logo, X, y - 4, 22, 24);
    doc.font('B').fontSize(8).fillColor(GREEN).text(o.brand.name, X + (has ? 28 : 0), y, { width: W() / 2, lineBreak: false });
    doc.font('R').fontSize(8).fillColor(MUTED).text(current, X + W() / 2, y, { width: W() / 2, align: 'right', lineBreak: false });
    doc.moveTo(X, y + 20).lineTo(X + W(), y + 20).strokeColor('#c9d3cd').lineWidth(0.5).stroke();
    doc.fillColor('#111'); doc.x = X; doc.y = 50;
  };
  let first = true;
  doc.on('pageAdded', () => { if (!first) smallHeader(); });

  // En-tête de la première page
  const bandH = 96;
  doc.rect(0, 0, doc.page.width, bandH).fill(GREEN);
  if (o.brand.logo) { doc.roundedRect(X - 4, 12, 76, 74, 6).fill('#ffffff'); drawLogo(doc, o.brand.logo, X, 15, 68, 68); }
  const tx = o.brand.logo ? X + 86 : X;
  doc.fillColor('#fff').font('B').fontSize(17).text(o.brand.name, tx, 20, { width: doc.page.width - tx - X });
  doc.font('R').fontSize(12).text(o.title, tx, doc.y + 2, { width: doc.page.width - tx - X });
  if (o.subtitle) doc.fontSize(9).fillColor('#d9e6de').text(o.subtitle, tx, doc.y + 2, { width: doc.page.width - tx - X });
  doc.fillColor('#111'); doc.x = X; doc.y = bandH + 16;
  first = false;
  if (o.brand.is_demo) { doc.font('B').fontSize(9.5).fillColor('#b42318').text('DONNÉES DE DÉMONSTRATION FICTIVES — ne pas utiliser pour une décision réelle.', X, doc.y, { width: W() }); doc.moveDown(0.4); doc.fillColor('#111'); }

  const ensure = (h: number) => { if (doc.y + h > doc.page.height - 60) doc.addPage(); };
  const api = {
    doc, X, W,
    setCurrent(t: string) { current = t; },
    ensure,
    newPage() { doc.addPage(); },
    title(t: string, sub?: string) {
      ensure(70); current = t;
      doc.font('B').fontSize(14).fillColor(GREEN).text(t, X, doc.y, { width: W() });
      if (sub) doc.font('R').fontSize(8.5).fillColor(MUTED).text(sub, X, doc.y + 1, { width: W() });
      doc.moveTo(X, doc.y + 3).lineTo(X + W(), doc.y + 3).strokeColor(GREEN).lineWidth(1).stroke();
      doc.moveDown(0.7); doc.fillColor('#111');
    },
    section(t: string) { ensure(50); doc.moveDown(0.4); doc.font('B').fontSize(10.5).fillColor(GREEN).text(t, X, doc.y, { width: W() }); doc.moveDown(0.25); doc.fillColor('#111'); },
    para(t: string, opts: any = {}) { ensure(16); doc.font(opts.bold ? 'B' : 'R').fontSize(opts.size ?? 9).fillColor(opts.color ?? '#111').text(t, X, doc.y, { width: W(), ...opts }); doc.fillColor('#111'); },
    note(t: string) { ensure(14); doc.font('R').fontSize(7.5).fillColor(MUTED).text(t, X, doc.y, { width: W() }); doc.fillColor('#111'); doc.moveDown(0.3); },
    missing(t = 'Données manquantes') { ensure(16); doc.font('B').fontSize(9).fillColor('#b45309').text(t, X, doc.y, { width: W() }); doc.fillColor('#111'); doc.moveDown(0.3); },
    /** Indicateurs clés sous forme de cartes (libellé, valeur). */
    cards(items: [string, string][]) {
      const per = Math.min(4, items.length || 1); const cw = (W() - (per - 1) * 6) / per; const ch = 38;
      for (let i = 0; i < items.length; i += per) {
        ensure(ch + 8); const y = doc.y;
        items.slice(i, i + per).forEach(([l, v], k) => {
          const x = X + k * (cw + 6);
          doc.roundedRect(x, y, cw, ch, 4).lineWidth(0.6).strokeColor('#c9d3cd').stroke();
          doc.font('R').fontSize(7).fillColor(MUTED).text(l.toUpperCase(), x + 6, y + 5, { width: cw - 12, lineBreak: false, ellipsis: true });
          const dm = v === 'Données manquantes';
          doc.font('B').fontSize(dm ? 8.5 : 10.5).fillColor(dm ? '#b45309' : '#111').text(v, x + 6, y + (dm ? 20 : 18), { width: cw - 12, lineBreak: false, ellipsis: true });
        });
        doc.y = y + ch + 6;
      }
      doc.fillColor('#111'); doc.x = X;
    },
    table(cols: Col[], rows: any[][], o2: { fs?: number; total?: any[]; empty?: string; strong?: boolean[] } = {}) {
      const fs = o2.fs ?? 7.5;
      // Colonnes de montants : « MAD » porté une seule fois dans l'en-tête, pour des chiffres lisibles sur une ligne
      const isMad = (v: any) => typeof v === 'string' && /^-?[\d\s.,]+ MAD$/.test(v);
      const all = [...rows, ...(o2.total ? [o2.total] : [])];
      cols = cols.map((c, i) => (all.some((r) => isMad(r[i])) && all.every((r) => r[i] == null || r[i] === '' || r[i] === '—' || isMad(r[i]) || typeof r[i] !== 'string' || !/\d/.test(r[i])) ? { ...c, h: `${c.h} (MAD)`, mad: true } : c)) as any;
      const strip = (r: any[]) => r.map((v, i) => ((cols[i] as any).mad && isMad(v) ? v.replace(/ MAD$/, '') : v));
      rows = rows.map(strip); if (o2.total) o2 = { ...o2, total: strip(o2.total) };
      const tot = cols.reduce((a, c) => a + c.w, 0); const ws = cols.map((c) => (c.w / tot) * W());
      const head = () => {
        doc.font('B').fontSize(fs); const hh = Math.max(...cols.map((c, i) => doc.heightOfString(c.h, { width: ws[i] - 6 }))) + 7;
        ensure(hh + 34); const y = doc.y; doc.rect(X, y, W(), hh).fill('#e7ede9'); let x = X; doc.fillColor(GREEN);
        cols.forEach((c, i) => { doc.text(c.h, x + 3, y + 3.5, { width: ws[i] - 6, align: c.align ?? 'left' }); x += ws[i]; }); doc.y = y + hh + 1; };
      const line = (rw: any[], bold: boolean, shade: boolean) => {
        doc.font(bold ? 'B' : 'R').fontSize(fs);
        const h = Math.max(...rw.map((c, i) => doc.heightOfString(String(c ?? '—'), { width: ws[i] - 6 }))) + 5;
        if (doc.y + h > doc.page.height - 60) { doc.addPage(); head(); doc.font(bold ? 'B' : 'R').fontSize(fs); }
        const y = doc.y; if (shade) doc.rect(X, y, W(), h).fill('#f5f8f6'); if (bold) doc.rect(X, y, W(), h).fill('#e7ede9');
        let x = X; doc.fillColor('#111');
        rw.forEach((c, i) => { doc.text(String(c ?? '—'), x + 3, y + 2.5, { width: ws[i] - 6, align: cols[i].align ?? 'left' }); x += ws[i]; });
        doc.y = y + h;
      };
      head();
      if (!rows.length) { doc.font('R').fontSize(8).fillColor(MUTED).text(o2.empty ?? 'Aucun élément sur la période.', X + 3, doc.y + 3, { width: W() }); doc.fillColor('#111'); doc.moveDown(0.6); }
      rows.forEach((rw, i) => line(rw, !!o2.strong?.[i], i % 2 === 1));
      if (o2.total && rows.length) line(o2.total, true, false);
      doc.moveDown(0.5); doc.x = X;
    },
    async finish(): Promise<Buffer> {
      const range = doc.bufferedPageRange();
      const stamp = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca', dateStyle: 'short', timeStyle: 'short' });
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i); doc.page.margins.bottom = 0;
        doc.font('R').fontSize(7).fillColor(MUTED).text(`${o.brand.name} · ${o.footer ?? o.title} · édité le ${stamp}${o.author ? ` par ${o.author}` : ''}${o.brand.is_demo ? ' · DONNÉES FICTIVES' : ''} · page ${i + 1}/${range.count}`,
          X, doc.page.height - 34, { width: W(), align: 'center', lineBreak: false });
      }
      doc.end();
      return done;
    },
  };
  return api;
}
export type Pdf = ReturnType<typeof createPdf>;
