import { Router } from 'express';
import { scopeOf, inList, forcedScope, maskBoard } from '../lib/scope.js';
import { z } from 'zod';
import { pdfFonts } from '../lib/fonts.js';
import { clubBrand, drawLogo } from '../lib/pdf.js';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { q, one } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError } from '../lib/http.js';
import { zDate, zId, opt } from '../lib/crud.js';
import { kpiBoard, budgetVsActual, treasuryAt, kpiF7, getSeason, completeness } from '../lib/kpi.js';
import { monthStart, monthEnd } from '../lib/kpi-core.js';

export const reports = Router();
const cid = (req: any) => req.user!.club_id as number;

export const mad = (c: number | null | undefined) => c == null ? '—' : new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(c / 100).replace(/ | /g, ' ') + ' MAD';
const num = (v: number | null | undefined, unit = '') => v == null ? '—' : new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(v).replace(/ | /g, ' ') + (unit ? ` ${unit}` : '');
const dfr = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—');
const mfr = (m: string) => new Date(m + 'T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const STATUS: Record<string, string> = { ok: 'Calculé', non_calculable: 'Non calculable', donnees_manquantes: 'Données manquantes' };
const LBL: Record<string, string> = { realisee: 'Réalisée', en_cours: 'En cours', planifiee: 'Planifiée', abandonnee: 'Abandonnée', ouverte: 'Ouverte', resolue: 'Résolue', ignoree: 'Sans suite', haute: 'Haute', moyenne: 'Moyenne', basse: 'Basse' };
const lbl = (k: string) => LBL[k] ?? k;
const gapText = (v: any) => v.gap_value == null ? '—' : v.gap_relative_unit === 'points' ? `${num(v.gap_value)} pts` : `${num(v.gap_value)}${v.gap_relative != null ? ` (${num(v.gap_relative)} %)` : ''}`;
const ASSESS: Record<string, string> = { favorable: 'Favorable', defavorable: 'Défavorable', conforme: 'Conforme', indetermine: '—' };
export function kpiValue(it: any, which: 'mensuel' | 'cumul') {
  const r = it[which];
  if (r.status !== 'ok') return STATUS[r.status];
  return it.definition.unit === 'MAD' ? mad(r.value) : num(r.display, it.definition.unit);
}

// ------------------------------------------------------------ Construction du rapport (données figées)
export async function buildSnapshot(clubId: number, seasonId: number, month: string, opts: { departmentId?: number | null; family?: string | null; validation?: string | null; restricted?: boolean; teamId?: number | null }) {
  const club = await one<any>('SELECT * FROM clubs WHERE id=$1', [clubId]);
  const season = await getSeason(clubId, seasonId); if (!season) throw new HttpError(404, 'Saison introuvable.');
  const m = monthStart(month); const end = monthEnd(m);
  const scope = { clubId, seasonId, departmentId: opts.departmentId ?? null };
  const board0 = await kpiBoard(scope, m, { teamId: opts.teamId ?? null });
  const board = opts.restricted ? maskBoard(board0) : board0;
  let items = board.items;
  if (opts.family) items = items.filter((i: any) => i.definition.family === opts.family);
  if (opts.validation) items = items.filter((i: any) => (i.review?.validation_status ?? 'a_valider') === opts.validation);
  const bvaM = await budgetVsActual(scope, { start: m, end });
  const bvaC = await budgetVsActual(scope, { start: season.start_date, end: end < season.end_date ? end : season.end_date });
  const asOf = board.asOf;
  const accounts = opts.restricted ? [] : await treasuryAt(clubId, asOf);
  const f1 = board.items.find((i: any) => i.definition.code === 'F1');
  const receivables = await q<any>(`SELECT r.reference, tp.name tiers, r.due_date, r.due_cents,
      r.due_cents - COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id AND x.receipt_date<=$2),0) rest
    FROM revenues r LEFT JOIN third_parties tp ON tp.id=r.third_party_id WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.op_date<=$2 ${opts.restricted ? ` AND r.department_id=${Number(opts.departmentId)}` : ''} ORDER BY r.due_date NULLS LAST`, [clubId, asOf]);
  const debts = await kpiF7(scope, asOf);
  const alerts = opts.restricted ? [] : await q<any>(`SELECT priority, reason, status, due_date, kpi_code FROM alerts WHERE club_id=$1 AND (status IN ('ouverte','en_cours') OR (detected_at::date BETWEEN $2 AND $3))
    ORDER BY CASE priority WHEN 'haute' THEN 0 WHEN 'moyenne' THEN 1 ELSE 2 END, detected_at DESC LIMIT 30`, [clubId, m, end]);
  const actions = opts.restricted ? [] : await q<any>(`SELECT title, responsible, due_date, status, is_corrective, expected_result, actual_result FROM actions WHERE club_id=$1 AND (status IN ('planifiee','en_cours') OR completed_at BETWEEN $2 AND $3) ORDER BY due_date`, [clubId, m, end]);
  const comp = await completeness(clubId, { start: m, end });
  const compCum = await completeness(clubId, { start: season.start_date, end });

  // Réserves de fiabilité : uniquement ce qui est constaté dans les données
  const reserves: string[] = [];
  if (!comp.complete) reserves.push(`La saisie du mois n'a pas été déclarée complète : les valeurs du mois sont provisoires.`);
  if (!compCum.complete) reserves.push(`Mois de la saison non déclarés complets : ${compCum.incomplete.map((x) => x.slice(5, 7) + '/' + x.slice(0, 4)).join(', ')}.`);
  for (const it of board.items) {
    for (const w of ['mensuel', 'cumul'] as const) {
      const r = it[w];
      if (r.status !== 'ok') reserves.push(`${it.definition.code} ${it.definition.name} (${w}) : ${STATUS[r.status]} — ${r.reason}`);
      for (const x of r.reserves ?? []) reserves.push(`${it.definition.code} (${w}) : ${x}`);
    }
    if (!it.target) reserves.push(`${it.definition.code} : aucun objectif approuvé pour la saison (écart non calculé).`);
  }

  // Synthèse exécutive factuelle (aucune recommandation inventée)
  const pick = (c: string) => board.items.find((i: any) => i.definition.code === c);
  const summary: string[] = [];
  if (f1) summary.push(`Trésorerie disponible au ${dfr(asOf)} : ${kpiValue(f1, 'cumul')}${f1.cumul.reserves?.length ? ' (sous réserve : ' + f1.cumul.reserves.join(' ') + ')' : ''}.`);
  for (const c of ['F2', 'F3', 'F5']) { const it = pick(c); if (it) summary.push(`${it.definition.name} — mois : ${kpiValue(it, 'mensuel')} ; cumul saison : ${kpiValue(it, 'cumul')}${it.target ? ` (objectif ${num(it.target.value, it.definition.unit)})` : ''}.`); }
  const f4 = pick('F4'); if (f4) summary.push(`Résultat de trésorerie du mois : ${kpiValue(f4, 'mensuel')}.`);
  const f7 = pick('F7'); if (f7) summary.push(`Dettes échues impayées : ${kpiValue(f7, 'cumul')}${f7.cumul.details ? ` auprès de ${f7.cumul.details.nombre_creanciers} créancier(s)` : ''}.`);
  const unf = board.items.filter((i: any) => i.variance.assessment === 'defavorable');
  summary.push(unf.length ? `Écarts défavorables par rapport aux objectifs approuvés : ${unf.map((i: any) => i.definition.code).join(', ')}.` : 'Aucun écart défavorable constaté sur les indicateurs dotés d\'un objectif approuvé.');
  summary.push(`${alerts.filter((a) => ['ouverte', 'en_cours'].includes(a.status)).length} alerte(s) en cours de traitement ; ${actions.filter((a) => a.status !== 'realisee' && a.due_date < end).length} action(s) en retard.`);

  const gaps = [...bvaC].filter((r) => r.ecart != null && r.budget).map((r) => ({ ...r, unfav: r.kind === 'depense' ? r.ecart : -r.ecart }))
    .filter((r) => r.unfav > 0).sort((a, b) => b.unfav - a.unfav).slice(0, 8);

  return {
    club: { name: club.name, level: club.level, logo_url: club.logo_url, is_demo: club.is_demo, address: club.address },
    season: { id: season.id, label: season.label, start: season.start_date, end: season.end_date },
    month: m, period_end: asOf, filters: opts,
    summary, kpis: items, sport: board.sport, budget: { mensuel: bvaM, cumul: bvaC }, main_gaps: gaps,
    treasury: { accounts, f1: f1?.cumul ?? null }, receivables: receivables.filter((r) => r.rest > 0), debts: debts.details,
    alerts, actions, reserves: Array.from(new Set(reserves)), youth: board.youth,
  };
}

reports.get('/reports', requirePerm('reports.read'), ah(async (req, res) => {
  const rp: any[] = [cid(req)];
  res.json(await q(`SELECT r.id, r.month, r.status, r.generated_at, r.validated_at, r.filters, s.label season_label, d.name department_name, ug.full_name generated_by_name, uv.full_name validated_by_name
    FROM reports r JOIN seasons s ON s.id=r.season_id LEFT JOIN departments d ON d.id=r.department_id LEFT JOIN users ug ON ug.id=r.generated_by LEFT JOIN users uv ON uv.id=r.validated_by
    WHERE r.club_id=$1${inList('r.department_id', (await scopeOf(req))?.deps, rp)} ORDER BY r.generated_at DESC`, rp));
}));
reports.post('/reports', requirePerm('reports.generate'), ah(async (req, res) => {
  const d = parse(z.object({ season_id: zId, month: zDate, department_id: opt(zId), family: opt(z.enum(['financier', 'sportif', 'formation', 'gouvernance'])), validation: opt(z.enum(['a_valider', 'valide', 'conteste'])) }), req.body);
  if (d.department_id && !(await one('SELECT 1 FROM departments WHERE id=$1 AND club_id=$2', [d.department_id, cid(req)]))) throw new HttpError(400, 'Département invalide.');
  const f = await forcedScope(req, d.department_id, null);
  if (f.restricted) d.department_id = f.departmentId;
  const snap = await buildSnapshot(cid(req), d.season_id, d.month, { departmentId: d.department_id, family: d.family, validation: d.validation, restricted: f.restricted, teamId: f.restricted ? f.teamId : null });
  const row = await one<any>(`INSERT INTO reports(club_id,season_id,month,department_id,filters,snapshot,generated_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, month, status, generated_at`,
    [cid(req), d.season_id, monthStart(d.month), d.department_id ?? null, JSON.stringify({ family: d.family ?? null, validation: d.validation ?? null }), JSON.stringify(snap), req.user!.id]);
  await audit(req, 'create', 'reports', row.id, null, { month: row.month });
  res.status(201).json(row);
}));
async function getReport(id: any, clubId: number) {
  const r = await one<any>(`SELECT r.*, ug.full_name generated_by_name, uv.full_name validated_by_name FROM reports r LEFT JOIN users ug ON ug.id=r.generated_by LEFT JOIN users uv ON uv.id=r.validated_by WHERE r.id=$1 AND r.club_id=$2`, [id, clubId]);
  if (!r) throw new HttpError(404, 'Rapport introuvable.'); return r;
}
async function getReportScoped(req: any, id: any) {
  const r = await getReport(id, cid(req)); const s = await scopeOf(req);
  if (s && !s.deps.includes(r.department_id)) throw new HttpError(404, 'Rapport introuvable.');
  return r;
}
reports.get('/reports/:id', requirePerm('reports.read'), ah(async (req, res) => { res.json(await getReportScoped(req, req.params.id)); }));
reports.post('/reports/:id/validate', requirePerm('reports.validate'), ah(async (req, res) => {
  const r = await getReportScoped(req, req.params.id);
  if (r.status === 'valide') throw new HttpError(409, 'Rapport déjà validé.');
  await q(`UPDATE reports SET status='valide', validated_by=$2, validated_at=now() WHERE id=$1`, [r.id, req.user!.id]);
  await audit(req, 'validate', 'reports', r.id, { status: r.status }, { status: 'valide' });
  res.json({ ok: true });
}));

// ------------------------------------------------------------ Exports
const meta = (r: any) => ({ genere: new Date(r.generated_at).toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca' }), auteur: r.generated_by_name ?? '—',
  statut: r.status === 'valide' ? `Validé par ${r.validated_by_name} le ${new Date(r.validated_at).toLocaleDateString('fr-FR', { timeZone: 'Africa/Casablanca' })}` : 'Brouillon (non validé)' });

reports.get('/reports/:id/export/:format', requirePerm('reports.read'), ah(async (req, res) => {
  const r = await getReportScoped(req, req.params.id);
  const s = r.snapshot; const fmt = req.params.format;
  const base = `rapport-${s.month.slice(0, 7)}-${r.id}`;
  await audit(req, 'export', 'reports', r.id, null, { format: fmt });
  if (fmt === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
    return res.send('﻿' + toCsv(r));
  }
  if (fmt === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    const wb = await toXlsx(r); return res.end(Buffer.from(await wb.xlsx.writeBuffer()));
  }
  if (fmt === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
    return toPdf(r, res, (await clubBrand(cid(req))).logo);
  }
  throw new HttpError(400, 'Format inconnu (pdf, xlsx, csv).');
}));

function csvCell(v: any) { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function toCsv(r: any) {
  const s = r.snapshot; const m = meta(r); const L: string[] = [];
  const row = (...c: any[]) => L.push(c.map(csvCell).join(';'));
  row('Rapport mensuel de contrôle de gestion', s.club.name); row('Période', mfr(s.month), 'Saison', s.season.label); row('Généré le', m.genere, 'Auteur', m.auteur); row('Statut', m.statut);
  if (s.club.is_demo) row('ATTENTION', 'Données de démonstration fictives');
  row(); row('INDICATEURS'); row('Code', 'Indicateur', 'Unité', 'Valeur mois', 'Valeur cumul', 'Objectif', 'Écart valeur', 'Écart relatif', 'Appréciation', 'Statut calcul', 'Validation', 'Commentaire', 'Action corrective');
  for (const it of s.kpis) row(it.definition.code, it.definition.name, it.definition.unit, it.mensuel.status === 'ok' ? it.mensuel.display : STATUS[it.mensuel.status], it.cumul.status === 'ok' ? it.cumul.display : STATUS[it.cumul.status],
    it.target?.value ?? '', it.variance.gap_value ?? '', it.variance.gap_relative != null ? `${it.variance.gap_relative} ${it.variance.gap_relative_unit}` : '', ASSESS[it.variance.assessment], STATUS[it.cumul.status],
    it.review?.validation_status ?? 'a_valider', it.review?.comment ?? '', it.review?.corrective_action ?? '');
  row(); row('BUDGET / RÉALISÉ (CUMUL SAISON, MAD)'); row('Type', 'Catégorie', 'Budget', 'Réalisé', 'Écart', 'Taux %', 'Engagé', 'Payé / Constaté');
  for (const b of s.budget.cumul) row(b.kind, b.name, b.budget == null ? '' : b.budget / 100, b.realise / 100, b.ecart == null ? '' : b.ecart / 100, b.taux ?? '', b.kind === 'depense' ? b.engage / 100 : '', b.kind === 'depense' ? b.paye / 100 : b.constate / 100);
  row(); row('RÉSERVES DE FIABILITÉ'); for (const x of s.reserves) row(x);
  return L.join('\r\n');
}

async function toXlsx(r: any) {
  const s = r.snapshot; const m = meta(r);
  const wb = new ExcelJS.Workbook(); wb.creator = 'Contrôle de gestion club'; wb.created = new Date();
  const header = (ws: ExcelJS.Worksheet, cols: { h: string; w: number }[]) => {
    ws.columns = cols.map((c) => ({ header: c.h, width: c.w }));
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A2E' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  };
  const ws0 = wb.addWorksheet('Synthèse');
  ws0.columns = [{ width: 28 }, { width: 100 }];
  [['Club', s.club.name], ['Saison', s.season.label], ['Période', mfr(s.month)], ['Généré le', m.genere], ['Auteur', m.auteur], ['Statut', m.statut],
   ...(s.club.is_demo ? [['ATTENTION', 'Données de démonstration fictives']] : [])].forEach((x) => ws0.addRow(x));
  ws0.addRow([]); ws0.addRow(['Synthèse exécutive']).font = { bold: true };
  s.summary.forEach((x: string) => ws0.addRow(['', x]));
  const k = wb.addWorksheet('Indicateurs');
  header(k, [{ h: 'Code', w: 7 }, { h: 'Famille', w: 12 }, { h: 'Indicateur', w: 38 }, { h: 'Unité', w: 10 }, { h: 'Mois', w: 16 }, { h: 'Cumul', w: 16 }, { h: 'Objectif', w: 12 }, { h: 'Écart', w: 12 }, { h: 'Écart relatif', w: 14 }, { h: 'Appréciation', w: 13 }, { h: 'Statut', w: 18 }, { h: 'Motif / réserve', w: 60 }, { h: 'Responsable', w: 22 }, { h: 'Validation', w: 12 }, { h: 'Commentaire', w: 40 }, { h: 'Action corrective', w: 40 }]);
  for (const it of s.kpis) k.addRow([it.definition.code, it.definition.family, it.definition.name, it.definition.unit, it.mensuel.status === 'ok' ? it.mensuel.display : STATUS[it.mensuel.status],
    it.cumul.status === 'ok' ? it.cumul.display : STATUS[it.cumul.status], it.target?.value ?? null, it.variance.gap_value, it.variance.gap_relative != null ? `${it.variance.gap_relative} ${it.variance.gap_relative_unit}` : null,
    ASSESS[it.variance.assessment], STATUS[it.cumul.status], [it.cumul.reason, ...(it.cumul.reserves ?? [])].filter(Boolean).join(' '), it.definition.responsible, it.review?.validation_status ?? 'a_valider', it.review?.comment ?? '', it.review?.corrective_action ?? '']);
  for (const [name, rows] of [['Budget-réalisé mois', s.budget.mensuel], ['Budget-réalisé cumul', s.budget.cumul]] as const) {
    const b = wb.addWorksheet(name);
    header(b, [{ h: 'Type', w: 10 }, { h: 'Catégorie', w: 40 }, { h: 'Budget (MAD)', w: 16 }, { h: 'Réalisé (MAD)', w: 16 }, { h: 'Écart (MAD)', w: 16 }, { h: 'Taux %', w: 10 }, { h: 'Engagé', w: 14 }, { h: 'Comptabilisé', w: 14 }, { h: 'Payé', w: 14 }, { h: 'Constaté', w: 14 }, { h: 'Encaissé', w: 14 }]);
    for (const x of rows as any[]) b.addRow([x.kind, x.name, x.budget == null ? null : x.budget / 100, x.realise / 100, x.ecart == null ? null : x.ecart / 100, x.taux, x.engage / 100, x.comptabilise / 100, x.paye / 100, x.constate / 100, x.encaisse / 100]);
    [3, 4, 5, 7, 8, 9, 10, 11].forEach((c) => (b.getColumn(c).numFmt = '#,##0.00'));
  }
  const t = wb.addWorksheet('Trésorerie');
  header(t, [{ h: 'Compte', w: 30 }, { h: 'Type', w: 10 }, { h: 'Solde comptable', w: 18 }, { h: 'Solde relevé', w: 18 }, { h: 'Indisponible', w: 16 }, { h: 'Disponible', w: 16 }, { h: 'Mvts non rapprochés', w: 20 }]);
  for (const a of s.treasury.accounts) t.addRow([a.name, a.type, a.book_balance / 100, a.statement_balance == null ? null : a.statement_balance / 100, a.restricted / 100, a.available / 100, a.unreconciled_movements]);
  [3, 4, 5, 6].forEach((c) => (t.getColumn(c).numFmt = '#,##0.00'));
  const cr = wb.addWorksheet('Créances');
  header(cr, [{ h: 'Référence', w: 16 }, { h: 'Tiers', w: 30 }, { h: 'Échéance', w: 12 }, { h: 'Dû (MAD)', w: 16 }, { h: 'Reste (MAD)', w: 16 }]);
  for (const x of s.receivables) cr.addRow([x.reference, x.tiers, dfr(x.due_date), x.due_cents / 100, x.rest / 100]);
  const de = wb.addWorksheet('Dettes échues');
  header(de, [{ h: 'Référence', w: 16 }, { h: 'Tiers', w: 30 }, { h: 'Échéance', w: 12 }, { h: 'Reste (MAD)', w: 16 }]);
  for (const x of s.debts?.dettes ?? []) de.addRow([x.reference, x.third_party, dfr(x.due_date), x.outstanding_cents / 100]);
  const al = wb.addWorksheet('Alertes');
  header(al, [{ h: 'Priorité', w: 10 }, { h: 'Motif', w: 90 }, { h: 'Statut', w: 12 }, { h: 'Échéance', w: 12 }]);
  for (const x of s.alerts) al.addRow([x.priority, x.reason, x.status, dfr(x.due_date)]);
  const ac = wb.addWorksheet("Plan d'action");
  header(ac, [{ h: 'Action', w: 50 }, { h: 'Responsable', w: 24 }, { h: 'Échéance', w: 12 }, { h: 'Statut', w: 12 }, { h: 'Corrective', w: 10 }, { h: 'Résultat attendu', w: 40 }, { h: 'Résultat constaté', w: 40 }]);
  for (const x of s.actions) ac.addRow([x.title, x.responsible, dfr(x.due_date), x.status, x.is_corrective ? 'Oui' : 'Non', x.expected_result, x.actual_result]);
  const re = wb.addWorksheet('Réserves');
  header(re, [{ h: 'Données manquantes et réserves de fiabilité', w: 140 }]);
  for (const x of s.reserves) re.addRow([x]);
  return wb;
}

function toPdf(r: any, out: { end: (b: Buffer) => any }, logo: Buffer | null = null) {
  const s = r.snapshot; const m = meta(r);
  const F = pdfFonts();
  const doc = new PDFDocument({ font: F.regular as any, size: 'A4', margins: { top: 50, bottom: 55, left: 45, right: 45 }, bufferPages: true, info: { Title: `Rapport mensuel ${mfr(s.month)} — ${s.club.name}`, Author: m.auteur } });
  doc.registerFont('R', F.regular as any); doc.registerFont('B', F.bold as any);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  doc.on('end', () => out.end(Buffer.concat(chunks)));
  const W = doc.page.width - 90; const X = 45; const GREEN = '#1f3a2e'; const MUTED = '#5b6660';
  const ensure = (h: number) => { if (doc.y + h > doc.page.height - 60) doc.addPage(); };
  let secNo = 0;
  const section = (title: string) => { ensure(60); doc.moveDown(0.8); doc.font('B').fontSize(12.5).fillColor(GREEN).text(`${++secNo}. ${title}`, X); doc.moveTo(X, doc.y + 2).lineTo(X + W, doc.y + 2).strokeColor('#c9d3cd').lineWidth(0.7).stroke(); doc.moveDown(0.5); doc.fillColor('#000'); };
  const para = (t: string, opts: any = {}) => { doc.font('R').fontSize(9.5).fillColor('#111').text(t, X, doc.y, { width: W, ...opts }); };
  const table = (cols: { h: string; w: number; align?: 'left' | 'right' | 'center' }[], rows: any[][], fs = 8) => {
    const tot = cols.reduce((a, c) => a + c.w, 0); const ws = cols.map((c) => (c.w / tot) * W);
    const drawHead = () => { ensure(22); const y = doc.y; doc.rect(X, y, W, 16).fill('#e7ede9'); let x = X; doc.font('B').fontSize(fs).fillColor(GREEN);
      cols.forEach((c, i) => { doc.text(c.h, x + 3, y + 4, { width: ws[i] - 6, align: c.align ?? 'left', lineBreak: false, ellipsis: true }); x += ws[i]; }); doc.y = y + 18; };
    drawHead();
    rows.forEach((rw, ri) => {
      doc.font('R').fontSize(fs);
      const h = Math.max(...rw.map((c, i) => doc.heightOfString(String(c ?? '—'), { width: ws[i] - 6 }))) + 6;
      if (doc.y + h > doc.page.height - 60) { doc.addPage(); drawHead(); doc.font('R').fontSize(fs); }
      const y = doc.y; if (ri % 2) doc.rect(X, y, W, h).fill('#f7f9f8');
      let x = X; doc.fillColor('#111');
      rw.forEach((c, i) => { doc.text(String(c ?? '—'), x + 3, y + 3, { width: ws[i] - 6, align: cols[i].align ?? 'left' }); x += ws[i]; });
      doc.y = y + h;
    });
    if (!rows.length) para('Aucun élément.', { oblique: true });
    doc.moveDown(0.3);
  };

  // Page de garde
  doc.rect(0, 0, doc.page.width, 150).fill(GREEN);
  if (logo) { doc.roundedRect(X - 4, 28, 98, 96, 8).fill('#ffffff'); drawLogo(doc, logo, X, 32, 90, 88); }
  const TX = logo ? X + 108 : X; const TW = W - (TX - X);
  doc.fillColor('#fff').font('B').fontSize(22).text(s.club.name, TX, 50, { width: TW });
  doc.font('R').fontSize(13).text(`Rapport mensuel de contrôle de gestion — ${mfr(s.month)}`, TX, doc.y + 6, { width: TW });
  doc.fontSize(10).text(`Saison ${s.season.label} · arrêté au ${dfr(s.period_end)}`, TX, doc.y + 4);
  doc.fillColor('#000'); doc.y = 170;
  table([{ h: 'Généré le', w: 1 }, { h: 'Auteur', w: 1 }, { h: 'Statut de validation', w: 1.6 }], [[m.genere, m.auteur, m.statut]], 8.5);
  if (s.filters?.departmentId || s.filters?.family || s.filters?.validation) para(`Filtres : ${[s.filters.departmentId ? 'département n° ' + s.filters.departmentId : '', s.filters.family ? 'famille ' + s.filters.family : '', s.filters.validation ? 'validation ' + s.filters.validation : ''].filter(Boolean).join(', ')}`);
  if (s.club.is_demo) { doc.moveDown(0.4); doc.font('B').fontSize(10).fillColor('#b42318').text('DONNÉES DE DÉMONSTRATION FICTIVES — ne pas utiliser pour une décision réelle.', X, doc.y, { width: W }); doc.fillColor('#000'); }

  section('Synthèse exécutive');
  s.summary.forEach((x: string) => { ensure(20); doc.font('R').fontSize(9.5).text('•  ' + x, X + 4, doc.y, { width: W - 4 }); doc.moveDown(0.2); });

  section('Situation de trésorerie');
  if (s.treasury.f1) para(`Trésorerie disponible : ${s.treasury.f1.status === 'ok' ? mad(s.treasury.f1.value) : STATUS[s.treasury.f1.status]}.`);
  table([{ h: 'Compte', w: 2.2 }, { h: 'Solde comptable', w: 1.4, align: 'right' }, { h: 'Solde relevé', w: 1.4, align: 'right' }, { h: 'Indisponible', w: 1.2, align: 'right' }, { h: 'Disponible', w: 1.4, align: 'right' }, { h: 'Non rapprochés', w: 1, align: 'right' }],
    s.treasury.accounts.map((a: any) => [`${a.name} (${a.type})`, mad(a.book_balance), a.statement_balance == null ? 'Aucun relevé' : mad(a.statement_balance), mad(a.restricted), mad(a.available), a.unreconciled_movements]));
  (s.treasury.f1?.reserves ?? []).forEach((x: string) => para('Réserve : ' + x));

  const fin = s.kpis.filter((i: any) => i.definition.family === 'financier');
  section('Recettes et dépenses');
  const g = (c: string) => s.kpis.find((i: any) => i.definition.code === c);
  const f3 = g('F3'); const f4 = g('F4');
  table([{ h: 'Flux', w: 2 }, { h: 'Mois', w: 1, align: 'right' }, { h: 'Cumul saison', w: 1, align: 'right' }], [
    ['Encaissements', mad(f4?.mensuel?.details?.encaissements_cents), mad(f4?.cumul?.details?.encaissements_cents)],
    ['Décaissements', mad(f4?.mensuel?.details?.decaissements_cents), mad(f4?.cumul?.details?.decaissements_cents)],
    ['Dépenses engagées', mad(f3?.mensuel?.details?.engagees_cents), mad(f3?.cumul?.details?.engagees_cents)],
    ['Dépenses comptabilisées', mad(f3?.mensuel?.details?.comptabilisees_cents), mad(f3?.cumul?.details?.comptabilisees_cents)],
    ['Dépenses payées', mad(f3?.mensuel?.details?.payees_cents), mad(f3?.cumul?.details?.payees_cents)],
  ]);

  section('Comparaison budget / réalisé (cumul saison)');
  para('Réalisé = encaissé pour les recettes, comptabilisé pour les dépenses. Écart = réalisé − budget.', { oblique: true });
  table([{ h: 'Catégorie', w: 2.6 }, { h: 'Budget', w: 1.2, align: 'right' }, { h: 'Réalisé', w: 1.2, align: 'right' }, { h: 'Écart', w: 1.2, align: 'right' }, { h: 'Taux', w: 0.7, align: 'right' }],
    s.budget.cumul.filter((b: any) => b.budget != null || b.realise).map((b: any) => [`${b.kind === 'recette' ? 'R' : 'D'} · ${b.name}`, b.budget == null ? 'Non budgété' : mad(b.budget), mad(b.realise), b.ecart == null ? '—' : mad(b.ecart), b.taux == null ? '—' : num(b.taux, '%')]), 7.5);

  section('Créances et dettes');
  para('Créances restant à recouvrer :');
  table([{ h: 'Référence', w: 1 }, { h: 'Tiers', w: 2 }, { h: 'Échéance', w: 1 }, { h: 'Reste dû', w: 1.2, align: 'right' }], s.receivables.slice(0, 25).map((x: any) => [x.reference, x.tiers ?? '—', dfr(x.due_date), mad(x.rest)]));
  if (s.receivables.length > 25) para(`… et ${s.receivables.length - 25} autre(s) (voir export Excel).`);
  para(`Dettes échues impayées par ancienneté : ${Object.entries(s.debts?.anciennete_cents ?? {}).map(([k, v]) => `${k} j : ${mad(v as number)}`).join(' · ')}`);
  table([{ h: 'Référence', w: 1 }, { h: 'Créancier', w: 2 }, { h: 'Échéance', w: 1 }, { h: 'Reste à payer', w: 1.2, align: 'right' }], (s.debts?.dettes ?? []).slice(0, 25).map((x: any) => [x.reference, x.third_party ?? '—', dfr(x.due_date), mad(x.outstanding_cents)]));

  const kpiTable = (items: any[]) => table([{ h: 'Indicateur', w: 2.3 }, { h: 'Mois', w: 1.1, align: 'right' }, { h: 'Cumul', w: 1.1, align: 'right' }, { h: 'Objectif', w: 0.9, align: 'right' }, { h: 'Écart', w: 1, align: 'right' }, { h: 'Lecture', w: 0.9 }, { h: 'Validation', w: 0.8 }],
    items.map((it: any) => [`${it.definition.code} · ${it.definition.name}`, kpiValue(it, 'mensuel'), kpiValue(it, 'cumul'), it.target ? num(it.target.value, it.definition.unit === 'MAD' ? 'MAD' : it.definition.unit) : 'Non fixé',
      gapText(it.variance), ASSESS[it.variance.assessment], ({ a_valider: 'À valider', valide: 'Validé', conteste: 'Contesté' } as any)[it.review?.validation_status ?? 'a_valider']]), 7.5);
  const comments = (items: any[]) => items.filter((it: any) => it.review?.comment || it.review?.corrective_action).forEach((it: any) => para(`${it.definition.code} — ${it.review.comment ?? ''}${it.review.corrective_action ? ' · Action : ' + it.review.corrective_action : ''}`));
  section('Indicateurs financiers'); kpiTable(fin); comments(fin);
  section('Indicateurs sportifs et de formation');
  const sp = s.sport?.cumul;
  if (sp) para(`${sp.equipe} — cumul : ${sp.matchs} match(s), ${sp.victoires} V / ${sp.nuls} N / ${sp.defaites} D, ${sp.points} points, buts ${sp.buts_marques}-${sp.buts_encaisses}.`);
  const spk = s.kpis.filter((i: any) => ['sportif', 'formation'].includes(i.definition.family)); kpiTable(spk); comments(spk);
  section('Indicateurs organisationnels'); const gov = s.kpis.filter((i: any) => i.definition.family === 'gouvernance'); kpiTable(gov); comments(gov);

  section('Principaux écarts budgétaires');
  table([{ h: 'Catégorie', w: 2.6 }, { h: 'Budget', w: 1.2, align: 'right' }, { h: 'Réalisé', w: 1.2, align: 'right' }, { h: 'Écart défavorable', w: 1.3, align: 'right' }],
    s.main_gaps.map((b: any) => [`${b.kind === 'recette' ? 'Recette' : 'Dépense'} · ${b.name}`, mad(b.budget), mad(b.realise), mad(b.unfav)]));
  section('Alertes prioritaires');
  table([{ h: 'Priorité', w: 0.7 }, { h: 'Motif', w: 4 }, { h: 'Statut', w: 0.8 }, { h: 'Échéance', w: 0.8 }], s.alerts.map((a: any) => [lbl(a.priority), a.reason, lbl(a.status), dfr(a.due_date)]));
  section("Plan d'action");
  table([{ h: 'Action', w: 2.6 }, { h: 'Responsable', w: 1.3 }, { h: 'Échéance', w: 0.8 }, { h: 'Statut', w: 0.8 }], s.actions.map((a: any) => [`${a.is_corrective ? '[Corrective] ' : ''}${a.title}`, a.responsible, dfr(a.due_date), lbl(a.status)]));
  section('Données manquantes et réserves de fiabilité');
  if (!s.reserves.length) para('Aucune réserve.');
  s.reserves.forEach((x: string) => { ensure(14); doc.font('R').fontSize(8).fillColor('#333').text('–  ' + x, X + 4, doc.y, { width: W - 4 }); });

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font('R').fontSize(7.5).fillColor(MUTED).text(`${s.club.name} · Rapport ${mfr(s.month)} · ${r.status === 'valide' ? 'Validé' : 'Brouillon'}${s.club.is_demo ? ' · DONNÉES FICTIVES' : ''} · page ${i + 1}/${range.count}`,
      X, doc.page.height - 38, { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
}
