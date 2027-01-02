// Store : documents remis ou envoyés — ticket de vente (80 mm ou A5), bon de retour / avoir, bon de commande fournisseur.
import PDFDocument from 'pdfkit';
import { pdfFonts } from './fonts.js';
import { createPdf, dfrPdf as dfr, drawLogo, GREEN, madPdf as mad, MUTED, type Brand } from './pdf.js';
import { CONDITIONS, PO_STATUS, TERM_TRIGGERS } from './store-core.js';

const amount = (c: number) => mad(c).replace(/ MAD$/, '');
const hour = (t: any) => new Date(t).toLocaleTimeString('fr-FR', { timeZone: 'Africa/Casablanca', hour: '2-digit', minute: '2-digit' });
const FINAL: Record<string, string> = { revendable: 'remis en stock', defectueux: 'écarté (défectueux)', endommage: 'écarté (endommagé)' };
interface StoreInfo { store_name: string; receipt_footer: string | null }

function open(size: string | [number, number], margin: number, title: string, author: string) {
  const F = pdfFonts(); const doc: any = new PDFDocument({ font: F.regular as any, size: size as any, margins: { top: margin, bottom: margin, left: margin, right: margin }, bufferPages: true, info: { Title: title, Author: author } });
  doc.registerFont('R', F.regular as any); doc.registerFont('B', F.bold as any);
  const chunks: Buffer[] = []; doc.on('data', (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  return { doc, done };
}

// ------------------------------------------------------------ Ticket de caisse 80 mm (hauteur ajustée au contenu)
export async function ticketPdf(s: any, brand: Brand, st: StoreInfo): Promise<Buffer> {
  const width = 226.77, X = 12, W = width - 2 * X; const title = `Ticket ${s.number}`;
  const draw = (doc: any) => {
    doc.y = 12;
    const center = (t: string, font: 'R' | 'B', size: number, color = '#000') => doc.font(font).fontSize(size).fillColor(color).text(t, X, doc.y, { width: W, align: 'center' });
    const pair = (l: string, r: string, o: { font?: 'R' | 'B'; size?: number; color?: string; indent?: number } = {}) => {
      doc.font(o.font ?? 'R').fontSize(o.size ?? 8).fillColor(o.color ?? '#000'); const y = doc.y; const rw = doc.widthOfString(r) + 2; const i = o.indent ?? 0;
      doc.text(r, X + W - rw, y, { width: rw, align: 'right', lineBreak: false }); doc.text(l, X + i, y, { width: W - rw - 6 - i }); doc.moveDown(0.15);
    };
    const rule = () => { doc.moveDown(0.35); doc.moveTo(X, doc.y).lineTo(X + W, doc.y).dash(2, { space: 2 }).lineWidth(0.6).strokeColor('#555').stroke().undash(); doc.moveDown(0.45); };
    if (drawLogo(doc, brand.logo, X + W / 2 - 24, doc.y, 48, 48)) doc.y += 52;
    center(brand.name, 'B', 10); center(st.store_name, 'R', 9); const contact = [brand.address, brand.phone].filter(Boolean).join(' · '); if (contact) center(contact, 'R', 6.5, '#444');
    if (brand.is_demo) center('DONNÉES DE DÉMONSTRATION', 'B', 8, '#b42318');
    rule();
    center(`TICKET DE VENTE ${s.number}`, 'B', 9); center(`${dfr(s.sale_date)} à ${hour(s.sold_at)}`, 'R', 8);
    if (s.status === 'annulee') center('VENTE ANNULÉE', 'B', 12, '#b42318');
    pair('Vendeur', s.seller ?? '—'); if (s.customer) pair('Client', `${s.customer} (${s.customer_code})`);
    rule();
    for (const l of s.lines) {
      doc.font('B').fontSize(8).fillColor('#000').text(l.label, X, doc.y, { width: W }); pair(`${l.qty} × ${amount(l.unit_price_cents)}`, amount(l.gross_cents));
      if (l.discount_cents) pair('Remise', `− ${amount(l.discount_cents)}`, { indent: 8, size: 7.5 });
    }
    rule();
    if (s.discount_cents) { pair('Montant brut', amount(s.gross_cents)); pair('Remises', `− ${amount(s.discount_cents)}`); }
    pair('TOTAL', mad(s.net_cents), { font: 'B', size: 12 }); pair('Articles', String(s.units));
    rule();
    const paid = s.payments.filter((p: any) => !p.cancelled_at);
    for (const p of paid) { pair(p.method_label, amount(p.amount_cents)); if (p.tendered_cents != null && p.tendered_cents > p.amount_cents) { pair('Somme remise', amount(p.tendered_cents), { indent: 8, size: 7.5 }); pair('Rendu', amount(p.tendered_cents - p.amount_cents), { indent: 8, size: 7.5 }); } }
    if (s.rest_cents > 0) pair(`Reste à payer${s.due_date ? ` avant le ${dfr(s.due_date)}` : ''}`, amount(s.rest_cents), { font: 'B' });
    for (const r of s.returns) pair(`Retour ${r.number} du ${dfr(r.return_date)}`, `− ${amount(r.amount_cents)}`);
    rule();
    if (st.receipt_footer) center(st.receipt_footer, 'R', 7.5); center('Ce ticket ne vaut pas facture.', 'R', 6.5, '#444');
    return doc.y + 14;
  };
  const trial = open([width, 14000], 0, title, brand.name); const height = Math.min(14000, Math.max(200, Math.ceil(draw(trial.doc)))); trial.doc.end(); await trial.done;
  const { doc, done } = open([width, height], 0, title, brand.name); draw(doc); doc.end(); return done;
}

// ------------------------------------------------------------ Documents A5 (reçu de vente, bon de retour, avoir)
function a5(brand: Brand, st: StoreInfo, title: string, number: string) {
  const { doc, done } = open('A5', 32, `${title} ${number}`, brand.name); const X = 32, W = doc.page.width - 64; const bottom = () => doc.page.height - 44;
  const logo = drawLogo(doc, brand.logo, X, 26, 46, 48); const L = logo ? X + 54 : X;
  doc.font('B').fontSize(12).fillColor(GREEN).text(brand.name, L, 28, { width: 175 }); doc.font('R').fontSize(9).fillColor(MUTED).text(st.store_name, L, doc.y, { width: 175 });
  const contact = [brand.address, brand.phone, brand.email].filter(Boolean).join(' · '); if (contact) doc.fontSize(6.5).text(contact, L, doc.y, { width: 175 }); const left = doc.y;
  doc.font('B').fontSize(12).fillColor('#111').text(title, X + 190, 28, { width: W - 190, align: 'right' }); doc.fontSize(10).text(number, X + 190, doc.y, { width: W - 190, align: 'right' });
  doc.y = Math.max(left, doc.y, 76) + 6;
  if (brand.is_demo) { doc.font('B').fontSize(8).fillColor('#b42318').text('DONNÉES DE DÉMONSTRATION FICTIVES', X, doc.y, { width: W }); doc.moveDown(0.3); }
  const ensure = (h: number) => { if (doc.y + h > bottom()) { doc.addPage(); doc.y = 36; } };
  const api = {
    doc, X, W, ensure,
    info(items: [string, any][]) { for (const [l, v] of items) if (v) { ensure(13); const y = doc.y; doc.font('R').fontSize(8).fillColor(MUTED).text(l, X, y, { width: 86 }); doc.fillColor('#111').text(String(v), X + 88, y, { width: W - 88 }); doc.moveDown(0.15); } doc.moveDown(0.4); },
    table(cols: { h: string; w: number; right?: boolean }[], rows: string[][]) {
      const total = cols.reduce((a, c) => a + c.w, 0); const ws = cols.map((c) => (c.w / total) * W);
      const line = (cells: string[], head: boolean) => {
        doc.font(head ? 'B' : 'R').fontSize(7.5); const h = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: ws[i] - 6 }))) + 6; ensure(h); const y = doc.y;
        if (head) doc.rect(X, y, W, h).fill('#e7ede9'); doc.fillColor(head ? GREEN : '#111'); let x = X; cells.forEach((c, i) => { doc.text(c, x + 3, y + 3, { width: ws[i] - 6, align: cols[i].right ? 'right' : 'left' }); x += ws[i]; });
        doc.moveTo(X, y + h).lineTo(X + W, y + h).lineWidth(0.4).strokeColor('#c9d3cd').stroke(); doc.y = y + h;
      };
      line(cols.map((c) => c.h), true); rows.forEach((r) => line(r, false)); doc.moveDown(0.5);
    },
    total(l: string, v: string, strong = false) { ensure(16); const y = doc.y; doc.font(strong ? 'B' : 'R').fontSize(strong ? 11 : 8.5).fillColor('#111'); doc.text(l, X + W - 260, y, { width: 150, align: 'right' }); const next = doc.y; doc.text(v, X + W - 104, y, { width: 104, align: 'right' }); doc.y = Math.max(next, doc.y) + 1; },
    stamp(t: string) { ensure(22); doc.font('B').fontSize(13).fillColor('#b42318').text(t, X, doc.y, { width: W, align: 'center' }); doc.fillColor('#111'); doc.moveDown(0.3); },
    note(t: string) { ensure(14); doc.font('R').fontSize(7.5).fillColor(MUTED).text(t, X, doc.y, { width: W }); doc.fillColor('#111'); doc.moveDown(0.3); },
    async finish() {
      const range = doc.bufferedPageRange(); const stamp = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca', dateStyle: 'short', timeStyle: 'short' });
      for (let i = range.start; i < range.start + range.count; i++) { doc.switchToPage(i); doc.page.margins.bottom = 0; doc.font('R').fontSize(6.5).fillColor(MUTED).text(`${brand.name} · ${title} ${number} · édité le ${stamp} · page ${i + 1}/${range.count}`, X, doc.page.height - 26, { width: W, align: 'center', lineBreak: false }); }
      doc.end(); return done;
    },
  };
  return api;
}
export async function saleA5Pdf(s: any, brand: Brand, st: StoreInfo) {
  const d = a5(brand, st, 'REÇU DE VENTE', s.number);
  if (s.status === 'annulee') d.stamp('VENTE ANNULÉE');
  d.info([['Date', `${dfr(s.sale_date)} à ${hour(s.sold_at)}`], ['Vendeur', s.seller], ['Client', s.customer ? `${s.customer} (${s.customer_code})` : null], ['Commande', s.order_number], ['Échange', s.exchange_of?.number]]);
  d.table([{ h: 'Article', w: 42 }, { h: 'Qté', w: 9, right: true }, { h: 'Prix unitaire', w: 17, right: true }, { h: 'Remise', w: 14, right: true }, { h: 'Montant', w: 18, right: true }],
    s.lines.map((l: any) => [`${l.label}\n${l.sku}`, String(l.qty), amount(l.unit_price_cents), l.discount_cents ? amount(l.discount_cents) : '—', amount(l.gross_cents - l.discount_cents)]));
  const shared = s.lines.reduce((a: number, l: any) => a + l.share_discount_cents, 0);
  d.total('Montant brut', mad(s.gross_cents)); if (s.discount_cents) d.total(shared && shared === s.discount_cents ? 'Remise globale' : 'Remises', `− ${mad(s.discount_cents)}`); d.total('Montant net', mad(s.net_cents), true);
  for (const p of s.payments.filter((x: any) => !x.cancelled_at)) { d.total(`${p.method_label} le ${dfr(p.paid_on)}${p.reference ? ` (${p.reference})` : ''}`, mad(p.amount_cents)); if (p.tendered_cents > p.amount_cents) d.total('Somme remise / rendu', `${amount(p.tendered_cents)} / ${amount(p.tendered_cents - p.amount_cents)}`); }
  if (s.rest_cents > 0) d.total(`Reste à payer${s.due_date ? ` avant le ${dfr(s.due_date)}` : ''}`, mad(s.rest_cents), true);
  for (const r of s.returns) d.total(`Retour ${r.number}`, `− ${mad(r.amount_cents)}`);
  d.doc.moveDown(0.8); if (st.receipt_footer) d.note(st.receipt_footer); d.note('Montants en dirhams (MAD), toutes taxes comprises. Ce reçu ne vaut pas facture.');
  return d.finish();
}
export async function returnPdf(t: any, brand: Brand, st: StoreInfo) {
  const d = a5(brand, st, t.credit_no ? 'BON DE RETOUR ET AVOIR' : 'BON DE RETOUR', t.credit_no ? `${t.number} · ${t.credit_no}` : t.number);
  d.info([['Date', `${dfr(t.return_date)} à ${hour(t.returned_at)}`], ['Vente d’origine', t.sale_number ?? `Introuvable : ${t.no_sale_reason}`], ['Client', t.customer ? `${t.customer} (${t.customer_code})` : null], ['Motif', [t.motive_label, t.reason].filter(Boolean).join(' — ')], ['Règlement', t.settlement_label], ['Enregistré par', t.created_by_name]]);
  d.table([{ h: 'Article repris', w: 46 }, { h: 'Qté', w: 9, right: true }, { h: 'État constaté', w: 27 }, { h: 'Valeur reprise', w: 18, right: true }],
    t.lines.map((l: any) => [`${l.label}\n${l.sku}`, String(l.qty), `${CONDITIONS[l.condition]}${l.condition === 'en_attente' && l.final_state ? `, puis ${FINAL[l.final_state]}` : ''}`, amount(l.amount_cents)]));
  d.total('Valeur reprise', mad(t.amount_cents), true);
  if (t.offset_cents) d.total('Imputée sur le reste dû de la vente', mad(t.offset_cents));
  for (const r of t.refunds) d.total(`Remboursé : ${r.method_label} le ${dfr(r.paid_on)}`, mad(r.amount_cents));
  if (t.new_sale) d.total(`Nouvelle vente ${t.new_sale}`, mad(t.new_sale_cents));
  if (t.credit_no) { d.total(`Avoir ${t.credit_no}`, mad(t.credit_cents)); if (t.credit_used_cents) d.total('Déjà utilisé ou remboursé', mad(t.credit_used_cents)); d.total('Avoir disponible', mad(t.credit_cents - t.credit_used_cents), true); }
  d.doc.moveDown(0.8); if (t.credit_no && t.credit_cents > t.credit_used_cents) d.note('Présentez ce document pour utiliser l’avoir lors d’un prochain achat au Store.');
  d.note('Montants en dirhams (MAD).'); d.ensure(50); const y = d.doc.y + 8; d.doc.font('R').fontSize(8).fillColor('#111').text('Signature du client', d.X, y, { width: 150 }); d.doc.text('Pour le Store', d.X + d.W - 150, y, { width: 150, align: 'right' });
  return d.finish();
}

// ------------------------------------------------------------ Bon de commande fournisseur (A4)
export async function purchaseOrderPdf(o: any, supplier: any, brand: Brand, st: StoreInfo, author: string) {
  const pdf = createPdf({ brand, title: `Bon de commande ${o.number}`, subtitle: `${st.store_name} · ${dfr(o.ordered_on ?? o.order_date)}`, author, footer: `Bon de commande ${o.number}` });
  if (!['commandee', 'partielle', 'receptionnee'].includes(o.status)) pdf.para(`DOCUMENT PROVISOIRE — statut : ${PO_STATUS[o.status]}`, { bold: true, color: '#b42318' });
  pdf.section('Fournisseur');
  pdf.para([supplier.name, supplier.legal_name && supplier.legal_name !== supplier.name ? supplier.legal_name : null].filter(Boolean).join(' — '), { bold: true, size: 10 });
  for (const v of [supplier.contact_name && `Contact : ${supplier.contact_name}`, [supplier.phone, supplier.email].filter(Boolean).join(' · '), supplier.address, supplier.ice && `ICE : ${supplier.ice}`, supplier.terms && `Conditions : ${supplier.terms}`]) if (v) pdf.para(v);
  const ht = Number(o.vat_rate) > 0; const tag = ht ? ' HT' : ''; const groups = orderRows(o.lines); const many = o.parts.length > 1;
  for (const p of o.parts) {
    const rows = groups.filter((g) => g.destination === p.destination);
    pdf.section(many || p.destination !== 'store' ? `Articles commandés : ${p.label}` : 'Articles commandés');
    pdf.table([{ h: 'Référence', w: 11 }, { h: 'Désignation', w: 25 }, { h: 'Tailles', w: 22 }, { h: 'Délai', w: 13 }, { h: 'Qté', w: 6, align: 'right' }, { h: `Prix${tag}`, w: 10, align: 'right' }, { h: `Montant${tag}`, w: 13, align: 'right' }],
      rows.map((g) => [g.sku, g.label, g.sizes, dfr(g.expected_date), String(g.qty), g.unit ? mad(g.unit) : 'Offert', `${mad(g.amount)}${g.discount ? ` (remise ${mad(g.discount)})` : ''}`]), { fs: 8, total: ['', 'Total', '', '', String(rows.reduce((n, g) => n + g.qty, 0)), '', mad(p.goods)] });
  }
  if (o.shipping_cents) pdf.para(`Transport${tag} : ${mad(o.shipping_cents)}`); if (o.other_cents) pdf.para(`${o.other_label ?? 'Autres coûts'}${tag} : ${mad(o.other_cents)}`);
  if (ht) pdf.para(`Total HT : ${mad(o.ht_cents)} · TVA ${String(Number(o.vat_rate)).replace('.', ',')} % : ${mad(o.vat_cents)}`);
  pdf.para(`Montant total de la commande${ht ? ' TTC' : ''} : ${mad(o.total_cents)}`, { bold: true, size: 11 });
  if (o.terms.length) { pdf.section('Échéancier de paiement'); pdf.table([{ h: 'Versement', w: 46 }, { h: 'Part', w: 14, align: 'right' }, { h: 'Date', w: 20 }, { h: `Montant${ht ? ' TTC' : ''}`, w: 20, align: 'right' }], o.terms.map((t: any) => [t.label, `${String(t.percent).replace('.', ',')} %`, t.due_date ? dfr(t.due_date) : TERM_TRIGGERS[t.due_on], mad(t.amount_cents)]), { fs: 8.5 }); }
  if (o.expected_date) pdf.para(`Livraison attendue le ${dfr(o.expected_date)}.`); if (o.notes) { pdf.section('Observations'); pdf.para(o.notes); }
  pdf.ensure(80); pdf.doc.moveDown(2); const y = pdf.doc.y;
  pdf.doc.font('R').fontSize(9).fillColor('#111').text(`Préparée par : ${o.created_by_name ?? '—'}`, pdf.X, y, { width: pdf.W() / 2 }); pdf.doc.text(`Validée par : ${o.validated_by_name ?? 'en attente de validation'}`, pdf.X + pdf.W() / 2, y, { width: pdf.W() / 2 });
  return pdf.finish();
}

/** Lignes d'une commande regroupées par modèle (produit, couleur, modèle, prix, délai), tailles côte à côte. */
export function orderRows(lines: any[]) {
  const map = new Map<string, any>();
  for (const l of lines) {
    const k = [l.product_id, l.destination, l.color, l.model, l.unit_cost_cents, l.expected_date].join('|');
    const g = map.get(k) ?? { sku: l.sku, label: [l.name, [l.color, l.model].filter(Boolean).join(' · ')].filter(Boolean).join(' – '), destination: l.destination, unit: l.unit_cost_cents, expected_date: l.expected_date, qty: 0, amount: 0, discount: 0, list: [] as any[] };
    g.qty += l.qty; g.amount += l.goods_cents; g.discount += l.discount_cents ?? 0; g.list.push(l); map.set(k, g);
  }
  return [...map.values()].map((g) => ({ ...g, sizes: g.list.filter((l: any) => l.size).sort((a: any, b: any) => a.size_sort - b.size_sort).map((l: any) => `${l.size} : ${l.qty}`).join(' · ') || '—' }));
}
/** Bon de remise d'équipements, à faire signer par le bénéficiaire. */
export async function issuePdf(i: any, brand: Brand, st: StoreInfo, author: string, money: boolean, signature: Buffer | null = null) {
  const pdf = createPdf({ brand, title: `Bon de remise ${i.number}`, subtitle: `${i.space_label} · ${i.kind_label} · ${dfr(i.issue_date)}`, author, footer: `Bon de remise ${i.number}` });
  pdf.section('Bénéficiaire'); pdf.para([i.beneficiary, i.team && i.team !== i.beneficiary ? i.team : null].filter(Boolean).join(' — '), { bold: true, size: 10 });
  const more = [i.recipient && `Responsable : ${i.recipient}`, i.reason && `Motif : ${i.reason}`].filter(Boolean).join(' · '); if (more) pdf.para(more); if (i.status === 'annulee') pdf.para(`DISTRIBUTION ANNULÉE : ${i.cancel_reason ?? ''}`, { bold: true });
  pdf.section('Équipements remis');
  pdf.table([{ h: 'Référence', w: 18 }, { h: 'Désignation', w: money ? 48 : 62 }, { h: 'Quantité', w: 10, align: 'right' }, ...(money ? [{ h: 'Valeur', w: 14, align: 'right' as const }] : []), { h: 'Rendu', w: 10, align: 'right' }], i.lines.map((l: any) => [l.sku, l.label, String(l.qty), ...(money ? [mad(l.cost_cents)] : []), String(l.returned)]), { fs: 8.5 });
  if (i.notes) pdf.para(i.notes);
  pdf.para('Le bénéficiaire reconnaît avoir reçu ces équipements, propriété du club, et s’engage à en prendre soin et à signaler toute perte.');
  pdf.ensure(90); pdf.doc.moveDown(2); const y = pdf.doc.y; pdf.doc.font('R').fontSize(9).fillColor('#111').text(`Remis par : ${i.created_by_name ?? '—'}`, pdf.X, y, { width: pdf.W() / 2 }); pdf.doc.text(i.confirmed_at ? `Reçu par : ${i.confirm_name}` : 'Signature du bénéficiaire :', pdf.X + pdf.W() / 2, y, { width: pdf.W() / 2 });
  if (signature) pdf.doc.image(signature, pdf.X + pdf.W() / 2, y + 16, { fit: [180, 60] });
  void st; return pdf.finish();
}
