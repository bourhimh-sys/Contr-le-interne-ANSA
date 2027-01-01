// Import Excel / CSV : prévisualisation, contrôles, doublons, validation explicite, annulation, traçabilité.
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { q, one, tx } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError } from '../lib/http.js';
import { zId, zText } from '../lib/crud.js';
import { monthStart } from '../lib/kpi-core.js';

export const imports = Router();
const cid = (req: any) => req.user!.club_id as number;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export const TEMPLATES: Record<string, { cols: string[]; required: string[]; example: string[] }> = {
  recettes: {
    cols: ['reference', 'date', 'categorie', 'tiers', 'departement', 'montant_prevu', 'montant_du', 'date_echeance', 'mode_paiement', 'notes'],
    required: ['date', 'categorie'],
    example: ['', '15/09/2026', 'Sponsoring et partenariats', 'Sponsor exemple SARL', 'Commercial et marketing', '', '50000,00', '30/09/2026', 'Virement', 'Ligne d\'exemple à supprimer'],
  },
  depenses: {
    cols: ['reference', 'fournisseur', 'categorie', 'departement', 'date_engagement', 'montant_engage', 'montant_facture', 'date_facture', 'date_echeance', 'valide_par', 'notes'],
    required: ['categorie', 'date_engagement', 'montant_engage'],
    example: ['', 'Fournisseur exemple', 'Déplacements et hébergement', 'Équipe première', '02/09/2026', '12000,00', '12000,00', '05/09/2026', '05/10/2026', 'Trésorier', 'Ligne d\'exemple à supprimer'],
  },
  mouvements: {
    cols: ['date', 'libelle', 'montant', 'reference_externe'],
    required: ['date', 'libelle', 'montant'],
    example: ['03/09/2026', 'VIR RECU SPONSOR EXEMPLE', '50000,00', 'REL-0001'],
  },
};

// ------------------------------------------------------------ Lecture des fichiers
const norm = (s: any) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
const normHeader = (s: any) => norm(s).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export function parseCsv(text: string): string[][] {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; } else cell += ch; continue; }
    if (ch === '"') inQ = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

async function readFile(buf: Buffer, name: string): Promise<string[][]> {
  if (/\.csv$/i.test(name) || /\.txt$/i.test(name)) return parseCsv(buf.toString('utf8'));
  if (!/\.xlsx$/i.test(name)) throw new HttpError(400, 'Format accepté : .xlsx ou .csv');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any);
  const ws = wb.worksheets[0]; if (!ws) throw new HttpError(400, 'Classeur vide.');
  const out: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const vals: string[] = [];
    for (let c = 1; c <= r.cellCount; c++) {
      const v: any = r.getCell(c).value;
      if (v instanceof Date) vals.push(v.toISOString().slice(0, 10));
      else if (v && typeof v === 'object' && 'result' in v) vals.push(String(v.result ?? ''));
      else if (v && typeof v === 'object' && 'text' in v) vals.push(String(v.text));
      else vals.push(v == null ? '' : String(v));
    }
    if (vals.some((x) => x.trim() !== '')) out.push(vals);
  });
  return out;
}

export function parseDate(s: string): string | null {
  s = (s ?? '').trim(); if (!s) return null;
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  let y: number, mo: number, d: number;
  if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}
/** Montant au format marocain/français (« 1 234,56 », « 1234.56 », « -500 ») -> centimes. null si vide, NaN si invalide. */
export function parseAmount(s: string, allowNegative = false): number | null {
  s = String(s ?? '').trim().replace(/\s| | |MAD|DH|dh/g, '');
  if (!s) return null;
  if (/^-?\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return NaN;
  const v = Math.round(Number(s) * 100);
  if (!allowNegative && v < 0) return NaN;
  return v;
}

// ------------------------------------------------------------ Analyse
async function analyze(clubId: number, kind: string, raw: Record<string, string>[], accountId: number | null) {
  const cats = await q<any>('SELECT id,code,name,kind FROM categories WHERE club_id=$1', [clubId]);
  const maps = await q<any>('SELECT * FROM category_mappings WHERE club_id=$1', [clubId]);
  const deps = await q<any>('SELECT id,name FROM departments WHERE club_id=$1', [clubId]);
  const tps = await q<any>('SELECT id,name FROM third_parties WHERE club_id=$1', [clubId]);
  const closed = new Set((await q<any>(`SELECT month FROM periods WHERE club_id=$1 AND status='cloturee'`, [clubId])).map((p) => p.month));
  const ck = kind === 'recettes' ? 'recette' : 'depense';
  const findCat = (label: string) => {
    const n = norm(label);
    const m = maps.find((x) => x.kind === ck && norm(x.external_label) === n);
    if (m) return m.category_id;
    return cats.find((c) => c.kind === ck && (norm(c.name) === n || norm(c.code) === n))?.id ?? null;
  };
  const table = kind === 'recettes' ? 'revenues' : 'expenses';
  const existingRefs = kind === 'mouvements' ? new Set<string>() : new Set((await q<any>(`SELECT reference FROM ${table} WHERE club_id=$1`, [clubId])).map((r) => norm(r.reference)));
  const existingMv = kind === 'mouvements' && accountId ? new Set((await q<any>('SELECT mv_date,amount_cents,label FROM bank_movements WHERE account_id=$1', [accountId])).map((m) => `${m.mv_date}|${m.amount_cents}|${norm(m.label)}`)) : new Set<string>();
  const seen = new Set<string>();
  const rows = raw.map((r, i) => {
    const errors: string[] = []; const warnings: string[] = []; const v: any = {};
    const req = (k: string, label: string) => { if (!String(r[k] ?? '').trim()) errors.push(`${label} obligatoire`); };
    const date = (k: string, label: string, required = false) => { const raw = r[k]; if (!raw?.trim()) { if (required) errors.push(`${label} obligatoire`); return null; } const d = parseDate(raw); if (!d) errors.push(`${label} invalide (« ${raw} », format JJ/MM/AAAA)`); return d; };
    const amount = (k: string, label: string, required = false, neg = false) => { const a = parseAmount(r[k], neg); if (a == null) { if (required) errors.push(`${label} obligatoire`); return null; } if (Number.isNaN(a)) { errors.push(`${label} invalide (« ${r[k]} »)`); return null; } return a; };
    const checkClosed = (d: string | null, label: string) => { if (d && closed.has(monthStart(d))) errors.push(`${label} dans une période clôturée`); };

    if (kind === 'mouvements') {
      v.mv_date = date('date', 'Date', true); v.label = String(r.libelle ?? '').trim(); req('libelle', 'Libellé');
      v.amount_cents = amount('montant', 'Montant', true, true); v.external_ref = r.reference_externe?.trim() || null;
      if (v.amount_cents === 0) errors.push('Montant nul');
      checkClosed(v.mv_date, 'Date');
      const key = `${v.mv_date}|${v.amount_cents}|${norm(v.label)}`;
      if (existingMv.has(key)) errors.push('DOUBLON : mouvement identique déjà enregistré');
      else if (seen.has(key)) errors.push('DOUBLON : ligne identique dans le fichier');
      seen.add(key);
    } else {
      v.reference = String(r.reference ?? '').trim() || null;
      if (v.reference) {
        if (existingRefs.has(norm(v.reference))) errors.push(`DOUBLON : référence ${v.reference} déjà enregistrée`);
        else if (seen.has(norm(v.reference))) errors.push(`DOUBLON : référence ${v.reference} présente deux fois dans le fichier`);
        seen.add(norm(v.reference));
      }
      req('categorie', 'Catégorie');
      if (r.categorie?.trim()) { v.category_id = findCat(r.categorie); if (!v.category_id) errors.push(`Catégorie inconnue « ${r.categorie} » : créez une correspondance`); v.category_label = r.categorie; }
      const depLabel = kind === 'recettes' ? r.departement : r.departement;
      if (depLabel?.trim()) { v.department_id = deps.find((d) => norm(d.name) === norm(depLabel))?.id ?? null; if (!v.department_id) errors.push(`Département inconnu « ${depLabel} »`); }
      const tpLabel = kind === 'recettes' ? r.tiers : r.fournisseur;
      if (tpLabel?.trim()) { const t = tps.find((x) => norm(x.name) === norm(tpLabel)); v.third_party_id = t?.id ?? null; v.third_party_new = t ? null : tpLabel.trim(); if (!t) warnings.push(`Nouveau tiers « ${tpLabel.trim()} » créé à la validation`); }
      v.notes = r.notes?.trim() || null;
      if (kind === 'recettes') {
        v.op_date = date('date', 'Date', true); v.planned_cents = amount('montant_prevu', 'Montant prévu'); v.due_cents = amount('montant_du', 'Montant dû');
        v.due_date = date('date_echeance', "Date d'échéance"); v.payment_method = r.mode_paiement?.trim() || null;
        if (v.planned_cents == null && v.due_cents == null && !errors.some((e) => e.startsWith('Montant'))) errors.push('Montant prévu ou montant dû obligatoire');
        if (v.due_cents != null && !v.due_date) errors.push("Date d'échéance obligatoire si un montant est dû");
        checkClosed(v.op_date, 'Date');
        if (!v.reference && v.op_date) {
          const k = `${v.op_date}|${v.category_id}|${v.due_cents ?? v.planned_cents}|${norm(tpLabel)}`;
          if (seen.has(k)) warnings.push('Ligne similaire (date, catégorie, montant, tiers) déjà présente dans le fichier'); seen.add(k);
        }
      } else {
        v.commitment_date = date('date_engagement', "Date d'engagement", true); v.committed_cents = amount('montant_engage', 'Montant engagé', true);
        v.invoiced_cents = amount('montant_facture', 'Montant facturé'); v.invoice_date = date('date_facture', 'Date de facture'); v.due_date = date('date_echeance', "Date d'échéance");
        v.approver_name = r.valide_par?.trim() || null;
        if ((v.invoiced_cents == null) !== (v.invoice_date == null)) errors.push('Montant facturé et date de facture vont ensemble');
        if (v.invoiced_cents != null && !v.due_date) errors.push("Date d'échéance obligatoire pour une facture");
        checkClosed(v.commitment_date, "Date d'engagement"); checkClosed(v.invoice_date, 'Date de facture');
      }
    }
    const isDup = errors.some((e) => e.startsWith('DOUBLON'));
    return { line: i + 2, raw: r, values: v, errors, warnings, status: errors.length ? (isDup ? 'doublon' : 'erreur') : 'ok' };
  });
  return { rows, summary: { total: rows.length, ok: rows.filter((r) => r.status === 'ok').length, erreurs: rows.filter((r) => r.status === 'erreur').length, doublons: rows.filter((r) => r.status === 'doublon').length } };
}

// ------------------------------------------------------------ Routes
imports.get('/imports/templates/:kind', requirePerm('import.run'), ah(async (req, res) => {
  const [kind, ext] = String(req.params.kind).split('.');
  const t = TEMPLATES[kind]; if (!t) throw new HttpError(404, 'Modèle inconnu.');
  if (ext === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="modele-${kind}.csv"`);
    return res.send('﻿' + t.cols.join(';') + '\r\n' + t.example.join(';') + '\r\n');
  }
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(kind);
  ws.addRow(t.cols); ws.addRow(t.example); ws.getRow(1).font = { bold: true };
  ws.columns.forEach((c) => (c.width = 22));
  const help = wb.addWorksheet('Instructions');
  [['Colonnes obligatoires', t.required.join(', ')], ['Dates', 'Format JJ/MM/AAAA'], ['Montants', 'En dirhams, virgule décimale acceptée (ex. 12500,50). Mouvements : négatif = sortie.'],
   ['Catégories', 'Libellé ou code de catégorie du club, ou libellé ayant une correspondance configurée.'], ['Doublons', 'Une référence déjà connue est rejetée ; aucune donnée existante n\'est modifiée.'],
   ['Ligne 2', "Ligne d'exemple fictive à supprimer avant import."]].forEach((r) => help.addRow(r));
  help.getColumn(1).width = 24; help.getColumn(2).width = 100;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.setHeader('Content-Disposition', `attachment; filename="modele-${kind}.xlsx"`);
  res.end(Buffer.from(await wb.xlsx.writeBuffer()));
}));

imports.post('/imports', requirePerm('import.run'), upload.single('file'), ah(async (req, res) => {
  const kind = String(req.body.kind);
  const t = TEMPLATES[kind]; if (!t) throw new HttpError(400, "Type d'import inconnu.");
  if (!req.file) throw new HttpError(400, 'Aucun fichier reçu.');
  const accountId = kind === 'mouvements' ? Number(req.body.account_id) : null;
  if (kind === 'mouvements' && !(await one('SELECT 1 FROM bank_accounts WHERE id=$1 AND club_id=$2', [accountId, cid(req)]))) throw new HttpError(400, 'Choisissez le compte bancaire concerné.');
  const table = await readFile(req.file.buffer, req.file.originalname);
  if (table.length < 2) throw new HttpError(400, 'Le fichier ne contient aucune ligne de données.');
  const headers = table[0].map(normHeader);
  const missingCols = t.required.filter((c) => !headers.includes(c));
  const unknown = headers.filter((h) => h && !t.cols.includes(h));
  if (missingCols.length) throw new HttpError(400, `Colonnes obligatoires absentes : ${missingCols.join(', ')}.`, { attendues: t.cols, trouvees: headers });
  const raw = table.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()])));
  if (raw.length > 5000) throw new HttpError(400, 'Fichier trop volumineux (5 000 lignes maximum).');
  const a = await analyze(cid(req), kind, raw, accountId);
  const summary = { ...a.summary, colonnes_ignorees: unknown };
  const row = await one<any>(`INSERT INTO import_batches(club_id,kind,filename,account_id,rows,summary,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,kind,filename,status,summary,created_at`,
    [cid(req), kind, req.file.originalname.slice(0, 200), accountId, JSON.stringify(a.rows), JSON.stringify(summary), req.user!.id]);
  await audit(req, 'import_preview', 'import_batches', row.id, null, { kind, filename: row.filename, ...summary });
  res.status(201).json({ ...row, rows: a.rows });
}));

imports.get('/imports', requirePerm('import.run'), ah(async (req, res) => {
  res.json(await q(`SELECT b.id,b.kind,b.filename,b.status,b.summary,b.created_at,b.validated_at,u.full_name created_by_name,v.full_name validated_by_name
    FROM import_batches b LEFT JOIN users u ON u.id=b.created_by LEFT JOIN users v ON v.id=b.validated_by WHERE b.club_id=$1 ORDER BY b.created_at DESC LIMIT 100`, [cid(req)]));
}));
imports.get('/imports/:id', requirePerm('import.run'), ah(async (req, res) => {
  const b = await one('SELECT * FROM import_batches WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!b) throw new HttpError(404, 'Import introuvable.'); res.json(b);
}));
imports.post('/imports/:id/reanalyze', requirePerm('import.run'), ah(async (req, res) => {
  const b = await one<any>(`SELECT * FROM import_batches WHERE id=$1 AND club_id=$2 AND status='previsualise'`, [req.params.id, cid(req)]);
  if (!b) throw new HttpError(409, 'Import introuvable ou déjà traité.');
  const a = await analyze(cid(req), b.kind, b.rows.map((r: any) => r.raw), b.account_id);
  const summary = { ...a.summary, colonnes_ignorees: b.summary.colonnes_ignorees };
  await q('UPDATE import_batches SET rows=$2, summary=$3 WHERE id=$1', [b.id, JSON.stringify(a.rows), JSON.stringify(summary)]);
  res.json({ ...b, rows: a.rows, summary });
}));

imports.post('/imports/:id/validate', requirePerm('import.run'), ah(async (req, res) => {
  const b = await one<any>(`SELECT * FROM import_batches WHERE id=$1 AND club_id=$2`, [req.params.id, cid(req)]);
  if (!b) throw new HttpError(404, 'Import introuvable.');
  if (b.status !== 'previsualise') throw new HttpError(409, 'Cet import a déjà été validé ou annulé.');
  // Re-contrôle juste avant écriture (des données ont pu changer depuis la prévisualisation)
  const a = await analyze(cid(req), b.kind, b.rows.map((r: any) => r.raw), b.account_id);
  const okRows = a.rows.filter((r) => r.status === 'ok');
  if (!okRows.length) throw new HttpError(400, 'Aucune ligne valide à importer.');
  const inserted = await tx(async (c) => {
    let n = 0;
    const tpCache = new Map<string, number>();
    const tpId = async (name: string | null, existing: number | null, type: string) => {
      if (existing) return existing; if (!name) return null;
      if (tpCache.has(name)) return tpCache.get(name)!;
      const r = (await c.query(`INSERT INTO third_parties(club_id,name,type) VALUES ($1,$2,$3) ON CONFLICT (club_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [cid(req), name, type])).rows[0];
      tpCache.set(name, r.id); return r.id;
    };
    for (const r of okRows) {
      const v = r.values;
      if (b.kind === 'mouvements') {
        await c.query(`INSERT INTO bank_movements(account_id,mv_date,label,amount_cents,external_ref,data_origin,import_batch_id) VALUES ($1,$2,$3,$4,$5,'import',$6)`, [b.account_id, v.mv_date, v.label, v.amount_cents, v.external_ref, b.id]);
      } else if (b.kind === 'recettes') {
        const ref = v.reference || `REC-IMP${b.id}-${String(r.line).padStart(4, '0')}`;
        await c.query(`INSERT INTO revenues(club_id,reference,op_date,category_id,third_party_id,department_id,planned_cents,due_cents,due_date,payment_method,notes,data_origin,import_batch_id,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'import',$12,$13)`, [cid(req), ref, v.op_date, v.category_id, await tpId(v.third_party_new, v.third_party_id, 'autre'), v.department_id ?? null, v.planned_cents, v.due_cents, v.due_date, v.payment_method, v.notes, b.id, req.user!.id]);
      } else {
        const ref = v.reference || `DEP-IMP${b.id}-${String(r.line).padStart(4, '0')}`;
        await c.query(`INSERT INTO expenses(club_id,reference,third_party_id,category_id,department_id,commitment_date,committed_cents,invoiced_cents,invoice_date,due_date,approver_name,notes,data_origin,import_batch_id,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'import',$13,$14)`, [cid(req), ref, await tpId(v.third_party_new, v.third_party_id, 'fournisseur'), v.category_id, v.department_id ?? null, v.commitment_date, v.committed_cents, v.invoiced_cents, v.invoice_date, v.due_date, v.approver_name, v.notes, b.id, req.user!.id]);
      }
      n++;
    }
    const summary = { ...a.summary, importees: n, colonnes_ignorees: b.summary.colonnes_ignorees };
    await c.query(`UPDATE import_batches SET status='valide', validated_by=$2, validated_at=now(), rows=$3, summary=$4 WHERE id=$1`, [b.id, req.user!.id, JSON.stringify(a.rows), JSON.stringify(summary)]);
    await audit(req, 'import', 'import_batches', b.id, null, summary, null, c);
    return n;
  });
  res.json({ ok: true, importees: inserted, rejetees: a.rows.length - inserted });
}));

imports.post('/imports/:id/cancel', requirePerm('import.run'), ah(async (req, res) => {
  const b = await one<any>(`UPDATE import_batches SET status='annule' WHERE id=$1 AND club_id=$2 AND status='previsualise' RETURNING id`, [req.params.id, cid(req)]);
  if (!b) throw new HttpError(409, "Seul un import non validé peut être annulé.");
  await audit(req, 'cancel', 'import_batches', b.id, null, null);
  res.json({ ok: true });
}));

// Correspondances de catégories (libellés comptables externes -> catégories du club)
imports.get('/category-mappings', requirePerm('import.run'), ah(async (req, res) => {
  res.json(await q('SELECT m.*, c.name category_name FROM category_mappings m JOIN categories c ON c.id=m.category_id WHERE m.club_id=$1 ORDER BY m.kind, m.external_label', [cid(req)]));
}));
imports.post('/category-mappings', requirePerm('import.run'), ah(async (req, res) => {
  const d = parse(z.object({ kind: z.enum(['recette', 'depense']), external_label: zText(150).min(1), category_id: zId }), req.body);
  const c = await one<any>('SELECT kind FROM categories WHERE id=$1 AND club_id=$2', [d.category_id, cid(req)]);
  if (!c || c.kind !== d.kind) throw new HttpError(400, 'Catégorie invalide pour ce type.');
  const row = await one('INSERT INTO category_mappings(club_id,kind,external_label,category_id) VALUES ($1,$2,$3,$4) RETURNING *', [cid(req), d.kind, d.external_label, d.category_id]);
  await audit(req, 'create', 'category_mappings', (row as any).id, null, row);
  res.status(201).json(row);
}));
imports.delete('/category-mappings/:id', requirePerm('import.run'), ah(async (req, res) => {
  const row = await one('DELETE FROM category_mappings WHERE id=$1 AND club_id=$2 RETURNING *', [req.params.id, cid(req)]);
  if (!row) throw new HttpError(404, 'Introuvable.');
  await audit(req, 'delete', 'category_mappings', req.params.id, row, null);
  res.json({ ok: true });
}));
