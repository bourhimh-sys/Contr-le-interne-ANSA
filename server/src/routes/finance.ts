import { Router } from 'express';
import { z } from 'zod';
import { q, one, tx } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError, assertPeriodOpen, assertCanEditValidated, userCan } from '../lib/http.js';
import { zDate, zCents, zId, opt, zText, crud } from '../lib/crud.js';
import { scopeOf, isRestricted, inList, assertDepartment } from '../lib/scope.js';
import { revenueStatus, expenseStatus, todayCasablanca, monthStart, monthEnd, monthsBetween } from '../lib/kpi-core.js';
import { amountOf, budgetState, assertPayable, canValidate, expenseRules, isAdmin, needsValidation, validateExpense, validationIssues } from '../lib/expense-control.js';
import { treasuryAt, kpiF1, treasuryForecast, budgetVsActual, getSeason } from '../lib/kpi.js';

/** Recettes et dépenses créées par les modules École et Store : modifiables uniquement depuis ces modules (synchronisation garantie). */
async function notFromModule(req: any, table: 'revenues' | 'expenses', id: any) {
  const r = await one<any>(`SELECT data_origin FROM ${table} WHERE id=$1 AND club_id=$2`, [id, req.user!.club_id]);
  if (r?.data_origin === 'ecole') throw new HttpError(409, 'Opération gérée par le module École de loisirs : modifiez-la depuis ce module.');
  if (r?.data_origin === 'store') throw new HttpError(409, 'Opération gérée par le Store officiel : modifiez-la depuis ce module (ventes, retours ou achats).');
}
async function depOf(req: any, table: 'revenues' | 'expenses', id: any) {
  if (!isRestricted(req)) return;
  const r = await one<any>(`SELECT department_id FROM ${table} WHERE id=$1 AND club_id=$2`, [id, req.user!.club_id]);
  if (r && !(await scopeOf(req))!.deps.includes(r.department_id)) throw new HttpError(404, table === 'revenues' ? 'Recette introuvable.' : 'Dépense introuvable.');
}
export const finance = Router();
const cid = (req: any) => req.user!.club_id as number;

export async function nextRef(clubId: number, table: 'revenues' | 'expenses', prefix: string, date: string) {
  const y = date.slice(0, 4);
  const r = await one<any>(`SELECT COUNT(*)::int n FROM ${table} WHERE club_id=$1 AND reference LIKE $2`, [clubId, `${prefix}-${y}-%`]);
  let n = r.n + 1;
  for (;;) {
    const ref = `${prefix}-${y}-${String(n).padStart(4, '0')}`;
    if (!(await one(`SELECT 1 FROM ${table} WHERE club_id=$1 AND reference=$2`, [clubId, ref]))) return ref;
    n++;
  }
}
async function assertOwned(table: string, id: any, clubId: number) {
  if (id == null) return;
  const r = await one(`SELECT id FROM ${table} WHERE id=$1 AND club_id=$2`, [id, clubId]);
  if (!r) throw new HttpError(400, `Référence invalide (${table}).`);
}
async function assertCategory(id: number, clubId: number, kind: 'recette' | 'depense') {
  const c = await one<any>('SELECT kind FROM categories WHERE id=$1 AND club_id=$2', [id, clubId]);
  if (!c || c.kind !== kind) throw new HttpError(400, `Catégorie de ${kind} invalide.`);
}

// =====================================================================  BUDGET
finance.get('/budgets', requirePerm('finance.read'), ah(async (req, res) => {
  res.json(await q(`SELECT b.*, s.label season_label,
      (SELECT json_agg(json_build_object('id',v.id,'version_no',v.version_no,'status',v.status,'reason',v.reason,'created_at',v.created_at,'approved_at',v.approved_at,
         'approved_by',(SELECT full_name FROM users WHERE id=v.approved_by),'created_by',(SELECT full_name FROM users WHERE id=v.created_by),
         'total_recettes',(SELECT COALESCE(SUM(amount_cents),0) FROM budget_lines bl JOIN categories c ON c.id=bl.category_id WHERE bl.version_id=v.id AND c.kind='recette'),
         'total_depenses',(SELECT COALESCE(SUM(amount_cents),0) FROM budget_lines bl JOIN categories c ON c.id=bl.category_id WHERE bl.version_id=v.id AND c.kind='depense')) ORDER BY v.version_no DESC)
       FROM budget_versions v WHERE v.budget_id=b.id) versions
    FROM budgets b JOIN seasons s ON s.id=b.season_id WHERE b.club_id=$1 ${req.query.season_id ? 'AND b.season_id=$2' : ''} ORDER BY s.start_date DESC, b.name`,
    [cid(req), ...(req.query.season_id ? [req.query.season_id] : [])]));
}));

finance.post('/budgets', requirePerm('budget.write'), ah(async (req, res) => {
  const d = parse(z.object({ season_id: zId, name: zText(100).min(2) }), req.body);
  await assertOwned('seasons', d.season_id, cid(req));
  const out = await tx(async (c) => {
    const b = (await c.query('INSERT INTO budgets(club_id,season_id,name,created_by) VALUES ($1,$2,$3,$4) RETURNING *', [cid(req), d.season_id, d.name, req.user!.id])).rows[0];
    const v = (await c.query(`INSERT INTO budget_versions(budget_id,version_no,status,reason,created_by) VALUES ($1,1,'brouillon','Version initiale',$2) RETURNING *`, [b.id, req.user!.id])).rows[0];
    await audit(req, 'create', 'budgets', b.id, null, { ...b, version: v.id }, null, c);
    return { ...b, version_id: v.id };
  });
  res.status(201).json(out);
}));

async function getVersion(vid: any, clubId: number) {
  const v = await one<any>(`SELECT v.*, b.club_id, b.season_id, b.name budget_name, s.start_date, s.end_date, s.label season_label FROM budget_versions v
    JOIN budgets b ON b.id=v.budget_id JOIN seasons s ON s.id=b.season_id WHERE v.id=$1 AND b.club_id=$2`, [vid, clubId]);
  if (!v) throw new HttpError(404, 'Version de budget introuvable.');
  return v;
}

finance.get('/budget-versions/:vid', requirePerm('finance.read'), ah(async (req, res) => {
  const v = await getVersion(req.params.vid, cid(req));
  const bp: any[] = [v.id]; const bs = inList('department_id', (await scopeOf(req))?.deps, bp);
  const lines = await q(`SELECT category_id, department_id, month, amount_cents FROM budget_lines WHERE version_id=$1${bs} ORDER BY category_id, month`, bp);
  res.json({ ...v, months: monthsBetween(v.start_date, v.end_date), lines });
}));

finance.put('/budget-versions/:vid/lines', requirePerm('budget.write'), ah(async (req, res) => {
  const v = await getVersion(req.params.vid, cid(req));
  if (!['brouillon', 'rejete'].includes(v.status)) throw new HttpError(409, 'Cette version est soumise ou approuvée : elle ne peut plus être modifiée. Créez une révision.');
  const { lines } = parse(z.object({ lines: z.array(z.object({ category_id: zId, department_id: opt(zId), month: zDate, amount_cents: zCents })).max(5000) }), req.body);
  const months = new Set(monthsBetween(v.start_date, v.end_date));
  const cats = new Set((await q<any>('SELECT id FROM categories WHERE club_id=$1', [cid(req)])).map((c) => c.id));
  for (const l of lines) {
    if (!months.has(monthStart(l.month))) throw new HttpError(400, `Mois ${l.month} hors de la saison.`);
    if (!cats.has(l.category_id)) throw new HttpError(400, 'Catégorie invalide.');
  }
  const before = await one('SELECT COUNT(*)::int lignes, COALESCE(SUM(amount_cents),0)::bigint total FROM budget_lines WHERE version_id=$1', [v.id]);
  await tx(async (c) => {
    await c.query('DELETE FROM budget_lines WHERE version_id=$1', [v.id]);
    for (const l of lines) if (l.amount_cents > 0)
      await c.query('INSERT INTO budget_lines(version_id,category_id,department_id,month,amount_cents) VALUES ($1,$2,$3,$4,$5)', [v.id, l.category_id, l.department_id ?? null, monthStart(l.month), l.amount_cents]);
    if (v.status === 'rejete') await c.query(`UPDATE budget_versions SET status='brouillon' WHERE id=$1`, [v.id]);
    const after = (await c.query('SELECT COUNT(*)::int lignes, COALESCE(SUM(amount_cents),0)::bigint total FROM budget_lines WHERE version_id=$1', [v.id])).rows[0];
    await audit(req, 'update', 'budget_versions.lines', v.id, before, after, null, c);
  });
  res.json({ ok: true });
}));

finance.post('/budget-versions/:vid/submit', requirePerm('budget.write'), ah(async (req, res) => {
  const v = await getVersion(req.params.vid, cid(req));
  if (v.status !== 'brouillon') throw new HttpError(409, 'Seule une version en brouillon peut être soumise.');
  const n = await one<any>('SELECT COUNT(*)::int n FROM budget_lines WHERE version_id=$1', [v.id]);
  if (!n.n) throw new HttpError(400, 'Budget vide : saisissez au moins une ligne avant soumission.');
  await q(`UPDATE budget_versions SET status='soumis', submitted_at=now() WHERE id=$1`, [v.id]);
  await audit(req, 'submit', 'budget_versions', v.id, { status: v.status }, { status: 'soumis' });
  res.json({ ok: true });
}));

finance.post('/budget-versions/:vid/approve', requirePerm('budget.approve'), ah(async (req, res) => {
  const v = await getVersion(req.params.vid, cid(req));
  if (v.status !== 'soumis') throw new HttpError(409, 'Seule une version soumise peut être approuvée.');
  await tx(async (c) => {
    await c.query(`UPDATE budget_versions SET status='remplace' WHERE budget_id=$1 AND status='approuve'`, [v.budget_id]);
    await c.query(`UPDATE budget_versions SET status='approuve', approved_by=$2, approved_at=now() WHERE id=$1`, [v.id, req.user!.id]);
    await audit(req, 'approve', 'budget_versions', v.id, { status: 'soumis' }, { status: 'approuve' }, null, c);
  });
  res.json({ ok: true });
}));

finance.post('/budget-versions/:vid/reject', requirePerm('budget.approve'), ah(async (req, res) => {
  const v = await getVersion(req.params.vid, cid(req));
  const { reason } = parse(z.object({ reason: zText().min(5, 'Motif de rejet obligatoire') }), req.body);
  if (v.status !== 'soumis') throw new HttpError(409, 'Seule une version soumise peut être rejetée.');
  await q(`UPDATE budget_versions SET status='rejete' WHERE id=$1`, [v.id]);
  await audit(req, 'reject', 'budget_versions', v.id, { status: 'soumis' }, { status: 'rejete' }, reason);
  res.json({ ok: true });
}));

finance.post('/budgets/:id/revise', requirePerm('budget.write'), ah(async (req, res) => {
  const { reason } = parse(z.object({ reason: zText().min(5, 'Motif de révision obligatoire (5 caractères minimum)') }), req.body);
  const b = await one<any>('SELECT * FROM budgets WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!b) throw new HttpError(404, 'Budget introuvable.');
  const open = await one('SELECT id FROM budget_versions WHERE budget_id=$1 AND status IN (\'brouillon\',\'soumis\',\'rejete\')', [b.id]);
  if (open) throw new HttpError(409, 'Une version en cours (brouillon, soumise ou rejetée) existe déjà pour ce budget.');
  const last = await one<any>(`SELECT * FROM budget_versions WHERE budget_id=$1 AND status='approuve' ORDER BY version_no DESC LIMIT 1`, [b.id]);
  if (!last) throw new HttpError(409, 'Aucune version approuvée à réviser.');
  const nv = await tx(async (c) => {
    const no = (await c.query('SELECT MAX(version_no)+1 n FROM budget_versions WHERE budget_id=$1', [b.id])).rows[0].n;
    const v = (await c.query(`INSERT INTO budget_versions(budget_id,version_no,status,reason,created_by) VALUES ($1,$2,'brouillon',$3,$4) RETURNING *`, [b.id, no, reason, req.user!.id])).rows[0];
    await c.query('INSERT INTO budget_lines(version_id,category_id,department_id,month,amount_cents) SELECT $1,category_id,department_id,month,amount_cents FROM budget_lines WHERE version_id=$2', [v.id, last.id]);
    await audit(req, 'revise', 'budgets', b.id, { version: last.version_no }, { version: no }, reason, c);
    return v;
  });
  res.status(201).json(nv);
}));

finance.get('/budget-comparison', requirePerm('finance.read'), ah(async (req, res) => {
  const seasonId = Number(req.query.season_id); const month = String(req.query.month || todayCasablanca());
  const season = await getSeason(cid(req), seasonId); if (!season) throw new HttpError(404, 'Saison introuvable.');
  const sc = await scopeOf(req);
  let depId = req.query.department_id ? Number(req.query.department_id) : null;
  if (sc) { if (depId == null) depId = sc.deps[0]; await assertDepartment(req, depId); }
  const scope = { clubId: cid(req), seasonId, departmentId: depId };
  const end = monthEnd(month) < season.end_date ? monthEnd(month) : season.end_date;
  res.json({ mensuel: await budgetVsActual(scope, { start: monthStart(month), end: monthEnd(month) }), cumul: await budgetVsActual(scope, { start: season.start_date, end }) });
}));

// =====================================================================  RECETTES
const revenueSchema = z.object({
  reference: opt(zText(40)), op_date: zDate, category_id: zId, third_party_id: opt(zId), department_id: opt(zId), contract_id: opt(zId),
  planned_cents: opt(zCents), due_cents: opt(zCents), due_date: opt(zDate), payment_method: opt(zText(40)), attachment_id: opt(zId), notes: opt(zText(1000)),
  reason: opt(zText()),
});
export const REV_SELECT = `SELECT r.*, c.name category_name, tp.name third_party_name, d.name department_name, ct.title contract_title,
    COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id),0)::bigint received_cents,
    (SELECT MAX(receipt_date) FROM revenue_receipts x WHERE x.revenue_id=r.id) last_receipt_date,
    u.full_name validated_by_name
  FROM revenues r JOIN categories c ON c.id=r.category_id LEFT JOIN third_parties tp ON tp.id=r.third_party_id LEFT JOIN departments d ON d.id=r.department_id
  LEFT JOIN contracts ct ON ct.id=r.contract_id LEFT JOIN users u ON u.id=r.validated_by`;
export const withRevStatus = (r: any) => ({ ...r, status: revenueStatus(r, todayCasablanca()), remaining_cents: r.due_cents == null ? null : Math.max(0, r.due_cents - r.received_cents) });

finance.get('/revenues', requirePerm('finance.read'), ah(async (req, res) => {
  const p: any[] = [cid(req)]; let w = 'r.club_id=$1';
  if (req.query.from) { p.push(req.query.from); w += ` AND r.op_date>=$${p.length}`; }
  if (req.query.to) { p.push(req.query.to); w += ` AND r.op_date<=$${p.length}`; }
  if (req.query.category_id) { p.push(req.query.category_id); w += ` AND r.category_id=$${p.length}`; }
  if (req.query.contract_id) { p.push(req.query.contract_id); w += ` AND r.contract_id=$${p.length}`; }
  w += inList('r.department_id', (await scopeOf(req))?.deps, p);
  let rows = (await q(`${REV_SELECT} WHERE ${w} ORDER BY r.op_date DESC, r.id DESC`, p)).map(withRevStatus);
  if (req.query.status) rows = rows.filter((r) => r.status === req.query.status);
  res.json(rows);
}));
finance.get('/revenues/:id', requirePerm('finance.read'), ah(async (req, res) => {
  await depOf(req, 'revenues', req.params.id);
  const r = await one(`${REV_SELECT} WHERE r.id=$1 AND r.club_id=$2`, [req.params.id, cid(req)]);
  if (!r) throw new HttpError(404, 'Recette introuvable.');
  const receipts = await q(`SELECT rr.*, a.name account_name, (SELECT id FROM bank_movements m WHERE m.receipt_id=rr.id) movement_id FROM revenue_receipts rr JOIN bank_accounts a ON a.id=rr.account_id WHERE revenue_id=$1 ORDER BY receipt_date`, [req.params.id]);
  res.json({ ...withRevStatus(r), receipts });
}));

async function checkRevenueRefs(d: any, clubId: number) {
  await assertCategory(d.category_id, clubId, 'recette');
  await assertOwned('third_parties', d.third_party_id, clubId); await assertOwned('departments', d.department_id, clubId); await assertOwned('contracts', d.contract_id, clubId);
  if (d.due_cents != null && !d.due_date) throw new HttpError(400, "La date d'échéance est obligatoire lorsqu'un montant est dû.");
  if (d.planned_cents == null && d.due_cents == null) throw new HttpError(400, 'Renseignez au moins un montant prévu ou un montant dû.');
}

finance.post('/revenues', requirePerm('finance.write'), ah(async (req, res) => {
  await assertDepartment(req, req.body?.department_id ?? null, 'choisissez l’un de vos départements pour cette recette');
  const { reason, ...d } = parse(revenueSchema, req.body);
  await checkRevenueRefs(d, cid(req)); await assertPeriodOpen(cid(req), d.op_date);
  const ref = d.reference || await nextRef(cid(req), 'revenues', 'REC', d.op_date);
  const row = await one(`INSERT INTO revenues(club_id,reference,op_date,category_id,third_party_id,department_id,contract_id,planned_cents,due_cents,due_date,payment_method,attachment_id,notes,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [cid(req), ref, d.op_date, d.category_id, d.third_party_id ?? null, d.department_id ?? null, d.contract_id ?? null, d.planned_cents ?? null, d.due_cents ?? null, d.due_date ?? null, d.payment_method ?? null, d.attachment_id ?? null, d.notes ?? null, req.user!.id]);
  await audit(req, 'create', 'revenues', (row as any).id, null, row);
  res.status(201).json(row);
}));

finance.put('/revenues/:id', requirePerm('finance.write'), ah(async (req, res) => {
  await notFromModule(req, 'revenues', req.params.id);
  await depOf(req, 'revenues', req.params.id);
  await assertDepartment(req, req.body?.department_id ?? null, 'choisissez l’un de vos départements');
  const before = await one<any>('SELECT * FROM revenues WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'Recette introuvable.');
  if (before.cancelled) throw new HttpError(409, 'Recette annulée : modification impossible.');
  const { reason, ...d } = parse(revenueSchema, req.body);
  assertCanEditValidated(req, before, reason);
  await checkRevenueRefs(d, cid(req)); await assertPeriodOpen(cid(req), before.op_date); await assertPeriodOpen(cid(req), d.op_date);
  const rec = await one<any>('SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM revenue_receipts WHERE revenue_id=$1', [before.id]);
  if (rec.s > 0 && (d.due_cents == null || d.due_cents < rec.s)) throw new HttpError(400, `Le montant dû ne peut être inférieur aux encaissements déjà enregistrés (${rec.s / 100} MAD).`);
  const row = await one(`UPDATE revenues SET reference=COALESCE($3,reference), op_date=$4, category_id=$5, third_party_id=$6, department_id=$7, contract_id=$8, planned_cents=$9, due_cents=$10, due_date=$11,
      payment_method=$12, attachment_id=$13, notes=$14 WHERE id=$1 AND club_id=$2 RETURNING *`,
    [before.id, cid(req), d.reference || null, d.op_date, d.category_id, d.third_party_id ?? null, d.department_id ?? null, d.contract_id ?? null, d.planned_cents ?? null, d.due_cents ?? null, d.due_date ?? null, d.payment_method ?? null, d.attachment_id ?? null, d.notes ?? null]);
  await audit(req, before.validated_at ? 'update_validated' : 'update', 'revenues', before.id, before, row, reason);
  res.json(row);
}));

finance.post('/revenues/:id/validate', requirePerm('finance.validate'), ah(async (req, res) => {
  await depOf(req, 'revenues', req.params.id);
  const r = await one<any>('UPDATE revenues SET validated_by=$3, validated_at=now() WHERE id=$1 AND club_id=$2 AND validated_at IS NULL AND NOT cancelled RETURNING *', [req.params.id, cid(req), req.user!.id]);
  if (!r) throw new HttpError(409, 'Recette introuvable, annulée ou déjà validée.');
  await audit(req, 'validate', 'revenues', r.id, null, { validated_at: r.validated_at });
  res.json(r);
}));
finance.post('/revenues/:id/cancel', requirePerm('finance.write'), ah(async (req, res) => {
  await notFromModule(req, 'revenues', req.params.id);
  await depOf(req, 'revenues', req.params.id);
  const { reason } = parse(z.object({ reason: zText().min(5, "Motif d'annulation obligatoire") }), req.body);
  const before = await one<any>('SELECT * FROM revenues WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'Recette introuvable.');
  assertCanEditValidated(req, before, reason); await assertPeriodOpen(cid(req), before.op_date);
  const rec = await one<any>('SELECT COUNT(*)::int n FROM revenue_receipts WHERE revenue_id=$1', [before.id]);
  if (rec.n) throw new HttpError(409, 'Des encaissements sont enregistrés : supprimez-les avant d\'annuler la recette.');
  await q('UPDATE revenues SET cancelled=TRUE WHERE id=$1', [before.id]);
  await audit(req, 'cancel', 'revenues', before.id, before, { cancelled: true }, reason);
  res.json({ ok: true });
}));

finance.post('/revenues/:id/receipts', requirePerm('finance.write'), ah(async (req, res) => {
  await notFromModule(req, 'revenues', req.params.id);
  const d = parse(z.object({ receipt_date: zDate, amount_cents: zCents.min(1, 'Montant strictement positif'), account_id: zId, method: opt(zText(40)) }), req.body);
  const r = await one<any>('SELECT * FROM revenues WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!r) throw new HttpError(404, 'Recette introuvable.');
  if (r.cancelled) throw new HttpError(409, 'Recette annulée.');
  if (r.due_cents == null) throw new HttpError(400, "Enregistrez d'abord le montant dû (facturé / exigible) avant tout encaissement : une recette prévue n'est pas une somme due.");
  await assertOwned('bank_accounts', d.account_id, cid(req)); await assertPeriodOpen(cid(req), d.receipt_date);
  const s = await one<any>('SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM revenue_receipts WHERE revenue_id=$1', [r.id]);
  if (s.s + d.amount_cents > r.due_cents) throw new HttpError(400, `Encaissement supérieur au reste dû (${(r.due_cents - s.s) / 100} MAD).`);
  const row = await one('INSERT INTO revenue_receipts(revenue_id,receipt_date,amount_cents,account_id,method,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [r.id, d.receipt_date, d.amount_cents, d.account_id, d.method ?? r.payment_method ?? null, req.user!.id]);
  await audit(req, 'create', 'revenue_receipts', (row as any).id, null, { ...row, revenue: r.reference });
  res.status(201).json(row);
}));
finance.delete('/receipts/:id', requirePerm('finance.write'), ah(async (req, res) => {
  const { reason } = req.body ?? {};
  const x = await one<any>('SELECT rr.*, r.club_id, r.validated_at, r.reference, r.data_origin FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE rr.id=$1 AND r.club_id=$2', [req.params.id, cid(req)]);
  if (!x) throw new HttpError(404, 'Encaissement introuvable.');
  if (await one('SELECT 1 FROM school_payment_allocations WHERE revenue_receipt_id=$1', [x.id])) throw new HttpError(409, 'Encaissement d’un reçu de l’école de loisirs : annulez le reçu depuis le module École.');
  if (x.data_origin === 'store') throw new HttpError(409, 'Règlement géré par le Store officiel : corrigez-le depuis la vente ou le retour correspondant.');
  assertCanEditValidated(req, x, reason); await assertPeriodOpen(cid(req), x.receipt_date);
  const m = await one('SELECT id FROM bank_movements WHERE receipt_id=$1', [x.id]);
  if (m) throw new HttpError(409, 'Encaissement rapproché avec un relevé : annulez d\'abord le rapprochement.');
  await q('DELETE FROM revenue_receipts WHERE id=$1', [x.id]);
  await audit(req, 'delete', 'revenue_receipts', x.id, x, null, reason);
  res.json({ ok: true });
}));

// =====================================================================  DÉPENSES
const expenseSchema = z.object({
  reference: opt(zText(40)), third_party_id: opt(zId), category_id: zId, department_id: opt(zId), contract_id: opt(zId), youth_category_id: opt(zId),
  commitment_date: zDate, committed_cents: zCents, invoiced_cents: opt(zCents), invoice_date: opt(zDate), due_date: opt(zDate),
  approver_name: opt(zText(120)), attachment_id: opt(zId), notes: opt(zText(1000)), reason: opt(zText()),
});
export const EXP_SELECT = `SELECT e.*, c.name category_name, tp.name third_party_name, d.name department_name, ct.title contract_title, yc.name youth_category_name,
    COALESCE((SELECT SUM(amount_cents) FROM expense_payments x WHERE x.expense_id=e.id),0)::bigint paid_cents,
    (SELECT MAX(payment_date) FROM expense_payments x WHERE x.expense_id=e.id) last_payment_date, u.full_name validated_by_name
  FROM expenses e JOIN categories c ON c.id=e.category_id LEFT JOIN third_parties tp ON tp.id=e.third_party_id LEFT JOIN departments d ON d.id=e.department_id
  LEFT JOIN contracts ct ON ct.id=e.contract_id LEFT JOIN youth_categories yc ON yc.id=e.youth_category_id LEFT JOIN users u ON u.id=e.validated_by`;
export const withExpStatus = (e: any) => ({ ...e, status: expenseStatus(e, todayCasablanca()), remaining_cents: e.invoiced_cents == null ? null : Math.max(0, e.invoiced_cents - e.paid_cents) });

finance.get('/expenses', requirePerm('finance.read'), ah(async (req, res) => {
  const p: any[] = [cid(req)]; let w = 'e.club_id=$1';
  if (req.query.from) { p.push(req.query.from); w += ` AND e.commitment_date>=$${p.length}`; }
  if (req.query.to) { p.push(req.query.to); w += ` AND e.commitment_date<=$${p.length}`; }
  if (req.query.category_id) { p.push(req.query.category_id); w += ` AND e.category_id=$${p.length}`; }
  if (req.query.department_id) { p.push(req.query.department_id); w += ` AND e.department_id=$${p.length}`; }
  if (req.query.contract_id) { p.push(req.query.contract_id); w += ` AND e.contract_id=$${p.length}`; }
  w += inList('e.department_id', (await scopeOf(req))?.deps, p);
  let rows = (await q(`${EXP_SELECT} WHERE ${w} ORDER BY e.commitment_date DESC, e.id DESC`, p)).map(withExpStatus);
  if (req.query.status) rows = rows.filter((r) => r.status === req.query.status);
  res.json(rows);
}));
// ------------------------------------------------------------ Contrôle des dépenses : règles du club, budget disponible, dépenses à valider
finance.get('/expense-rules', requirePerm('finance.read'), ah(async (req, res) => { res.json(await expenseRules(cid(req))); }));
finance.put('/expense-rules', requirePerm('settings.manage'), ah(async (req, res) => {
  const d = parse(z.object({ validation: z.boolean(), validation_from_cents: zCents.min(0), receipt_from_cents: opt(zCents.min(0)) }), req.body); const before = await expenseRules(cid(req));
  await q(`INSERT INTO expense_rules(club_id,validation,validation_from_cents,receipt_from_cents,updated_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (club_id) DO UPDATE SET validation=EXCLUDED.validation, validation_from_cents=EXCLUDED.validation_from_cents, receipt_from_cents=EXCLUDED.receipt_from_cents, updated_by=EXCLUDED.updated_by, updated_at=now()`, [cid(req), d.validation, d.validation_from_cents, d.receipt_from_cents ?? null, req.user!.id]);
  const after = await expenseRules(cid(req)); await audit(req, 'update', 'expense_rules', cid(req), before, after); res.json(after);
}));
finance.get('/expenses/budget-check', requirePerm('finance.read'), ah(async (req, res) => {
  const d = parse(z.object({ category_id: z.coerce.number().int().positive(), date: zDate, amount_cents: z.coerce.number().int().min(0), exclude: z.coerce.number().int().optional() }), req.query); await assertOwned('categories', d.category_id, cid(req));
  res.json(await budgetState(cid(req), { ...d, departments: (await scopeOf(req))?.deps ?? null }));
}));
/** Dépenses en attente de validation, avec ce qu'il faut pour décider : budget, pièce, auteur. */
finance.get('/expenses/pending', requirePerm('finance.read'), ah(async (req, res) => {
  const r = await expenseRules(cid(req)); const p: any[] = [cid(req)]; const w = inList('e.department_id', (await scopeOf(req))?.deps, p);
  const all = (await q<any>(`SELECT x.*, cu.full_name created_by_name, ru.full_name rejected_by_name FROM (${EXP_SELECT} WHERE e.club_id=$1 AND NOT e.cancelled AND e.validated_at IS NULL${w}) x LEFT JOIN users cu ON cu.id=x.created_by LEFT JOIN users ru ON ru.id=x.rejected_by ORDER BY x.commitment_date, x.id`, p)).filter((e) => needsValidation(r, e));
  const rows: any[] = []; for (const e of all) { const paid = e.paid_cents >= amountOf(e); rows.push({ ...withExpStatus(e), amount_cents: amountOf(e), already_paid: paid, can_validate: userCan(req, 'finance.validate') && canValidate(req, e), issues: e.rejected_at ? [] : (await validationIssues(cid(req), e, r)).map((i) => i.text), no_receipt: !e.attachment_id }); }
  const wait = rows.filter((e) => !e.rejected_at && !e.already_paid); res.json({ rules: r, rows, count: wait.length, total_cents: wait.reduce((a, e) => a + e.amount_cents, 0), to_decide: wait.filter((e) => e.can_validate).length, rejected: rows.filter((e) => e.rejected_at).length, paid_unvalidated: rows.filter((e) => e.already_paid && !e.rejected_at).length });
}));
finance.get('/expenses/:id', requirePerm('finance.read'), ah(async (req, res) => {
  await depOf(req, 'expenses', req.params.id);
  const e = await one(`${EXP_SELECT} WHERE e.id=$1 AND e.club_id=$2`, [req.params.id, cid(req)]);
  if (!e) throw new HttpError(404, 'Dépense introuvable.');
  const payments = await q(`SELECT p.*, a.name account_name, (SELECT id FROM bank_movements m WHERE m.payment_id=COALESCE(p.group_id, p.id)) movement_id FROM expense_payments p JOIN bank_accounts a ON a.id=p.account_id WHERE expense_id=$1 ORDER BY payment_date`, [req.params.id]);
  const rules = await expenseRules(cid(req)); const need = needsValidation(rules, e); const who = await one<any>('SELECT (SELECT full_name FROM users WHERE id=$1) created, (SELECT full_name FROM users WHERE id=$2) rejected', [(e as any).created_by, (e as any).rejected_by]);
  res.json({ ...withExpStatus(e), payments, needs_validation: need, can_validate: !(e as any).validated_at && userCan(req, 'finance.validate') && canValidate(req, e), created_by_name: who?.created ?? null, rejected_by_name: who?.rejected ?? null, issues: need ? (await validationIssues(cid(req), e, rules)).map((i) => i.text) : [] });
}));

async function checkExpenseRefs(d: any, clubId: number) {
  await assertCategory(d.category_id, clubId, 'depense');
  for (const [t, k] of [['third_parties', 'third_party_id'], ['departments', 'department_id'], ['contracts', 'contract_id'], ['youth_categories', 'youth_category_id']]) await assertOwned(t, d[k], clubId);
  if ((d.invoiced_cents == null) !== (d.invoice_date == null)) throw new HttpError(400, 'Montant facturé et date de facture vont ensemble.');
  if (d.invoiced_cents != null && !d.due_date) throw new HttpError(400, "La date d'échéance est obligatoire pour une facture.");
}

finance.post('/expenses', requirePerm('finance.write'), ah(async (req, res) => {
  await assertDepartment(req, req.body?.department_id ?? null, 'choisissez l’un de vos départements pour cette dépense');
  const { reason, ...d } = parse(expenseSchema, req.body);
  await checkExpenseRefs(d, cid(req)); await assertPeriodOpen(cid(req), d.commitment_date); await assertPeriodOpen(cid(req), d.invoice_date);
  const ref = d.reference || await nextRef(cid(req), 'expenses', 'DEP', d.commitment_date);
  const row = await one(`INSERT INTO expenses(club_id,reference,third_party_id,category_id,department_id,contract_id,youth_category_id,commitment_date,committed_cents,invoiced_cents,invoice_date,due_date,approver_name,attachment_id,notes,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    [cid(req), ref, d.third_party_id ?? null, d.category_id, d.department_id ?? null, d.contract_id ?? null, d.youth_category_id ?? null, d.commitment_date, d.committed_cents,
     d.invoiced_cents ?? null, d.invoice_date ?? null, d.due_date ?? null, d.approver_name ?? null, d.attachment_id ?? null, d.notes ?? null, req.user!.id]);
  await audit(req, 'create', 'expenses', (row as any).id, null, row);
  res.status(201).json(row);
}));

finance.put('/expenses/:id', requirePerm('finance.write'), ah(async (req, res) => {
  await notFromModule(req, 'expenses', req.params.id);
  await depOf(req, 'expenses', req.params.id);
  await assertDepartment(req, req.body?.department_id ?? null, 'choisissez l’un de vos départements');
  const before = await one<any>('SELECT * FROM expenses WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'Dépense introuvable.');
  if (before.cancelled) throw new HttpError(409, 'Dépense annulée : modification impossible.');
  const { reason, ...d } = parse(expenseSchema, req.body);
  // dépense validée : compléter la facture ou joindre la pièce reste possible à la personne qui saisit ; au-delà du montant validé, elle est à valider de nouveau
  const same = (k: string) => String((d as any)[k] ?? '') === String(before[k] ?? ''); const invoiceOnly = !!before.validated_at && !userCan(req, 'validated.edit') && ['third_party_id', 'category_id', 'department_id', 'contract_id', 'youth_category_id', 'commitment_date', 'committed_cents'].every(same);
  if (!invoiceOnly) assertCanEditValidated(req, before, reason); const again = invoiceOnly && d.invoiced_cents != null && d.invoiced_cents > Math.max(before.committed_cents, before.invoiced_cents ?? 0);
  await checkExpenseRefs(d, cid(req));
  for (const dt of [before.commitment_date, before.invoice_date, d.commitment_date, d.invoice_date]) await assertPeriodOpen(cid(req), dt);
  const paid = await one<any>('SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM expense_payments WHERE expense_id=$1', [before.id]);
  const cap = d.invoiced_cents ?? d.committed_cents;
  if (paid.s > cap) throw new HttpError(400, `Montant inférieur aux paiements déjà enregistrés (${paid.s / 100} MAD).`);
  const row = await one(`UPDATE expenses SET reference=COALESCE($3,reference), third_party_id=$4, category_id=$5, department_id=$6, contract_id=$7, youth_category_id=$8, commitment_date=$9, committed_cents=$10,
      invoiced_cents=$11, invoice_date=$12, due_date=$13, approver_name=$14, attachment_id=$15, notes=$16 WHERE id=$1 AND club_id=$2 RETURNING *`,
    [before.id, cid(req), d.reference || null, d.third_party_id ?? null, d.category_id, d.department_id ?? null, d.contract_id ?? null, d.youth_category_id ?? null, d.commitment_date, d.committed_cents,
     d.invoiced_cents ?? null, d.invoice_date ?? null, d.due_date ?? null, d.approver_name ?? null, d.attachment_id ?? null, d.notes ?? null]);
  if (again || before.rejected_at) await q(`UPDATE expenses SET ${again ? 'validated_by=NULL, validated_at=NULL, ' : ''}rejected_by=NULL, rejected_at=NULL, reject_reason=NULL WHERE id=$1`, [before.id]);   // corrigée : de nouveau soumise à validation
  await audit(req, before.validated_at ? 'update_validated' : 'update', 'expenses', before.id, before, row, again ? 'Facture supérieure au montant validé : à valider de nouveau.' : reason);
  res.json(await one('SELECT * FROM expenses WHERE id=$1', [before.id]));
}));

finance.post('/expenses/:id/validate', requirePerm('finance.validate'), ah(async (req, res) => {
  const { confirm } = parse(z.object({ confirm: z.boolean().optional() }), req.body ?? {});
  await depOf(req, 'expenses', req.params.id);
  const r = await tx(async (c) => {
    const e = (await c.query('SELECT * FROM expenses WHERE id=$1 AND club_id=$2 FOR UPDATE', [req.params.id, cid(req)])).rows[0]; if (!e) throw new HttpError(404, 'Dépense introuvable.');
    return validateExpense(req, e, { confirm, db: c });
  });
  res.json(r);
}));
/** Refus motivé : la dépense reste modifiable par la personne qui l'a saisie, et ne peut pas être payée. */
finance.post('/expenses/:id/reject', requirePerm('finance.validate'), ah(async (req, res) => {
  const { reason } = parse(z.object({ reason: zText().min(5, 'Motif du refus obligatoire (5 caractères minimum)') }), req.body); await depOf(req, 'expenses', req.params.id);
  const e = await one<any>('SELECT * FROM expenses WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!e) throw new HttpError(404, 'Dépense introuvable.');
  if (e.cancelled || e.validated_at) throw new HttpError(409, 'Dépense annulée ou déjà validée.'); if (!canValidate(req, e)) throw new HttpError(403, 'Vous avez saisi cette dépense : une autre personne habilitée, ou l’administrateur, doit se prononcer.');
  await q('UPDATE expenses SET rejected_by=$2, rejected_at=now(), reject_reason=$3 WHERE id=$1', [e.id, req.user!.id, reason]); await audit(req, 'reject', 'expenses', e.id, null, { reference: e.reference, montant: amountOf(e) }, reason); res.json({ ok: true });
}));
finance.post('/expenses/:id/cancel', requirePerm('finance.write'), ah(async (req, res) => {
  await notFromModule(req, 'expenses', req.params.id);
  await depOf(req, 'expenses', req.params.id);
  const { reason } = parse(z.object({ reason: zText().min(5, "Motif d'annulation obligatoire") }), req.body);
  const before = await one<any>('SELECT * FROM expenses WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'Dépense introuvable.');
  assertCanEditValidated(req, before, reason); await assertPeriodOpen(cid(req), before.commitment_date);
  const n = await one<any>('SELECT COUNT(*)::int n FROM expense_payments WHERE expense_id=$1', [before.id]);
  if (n.n) throw new HttpError(409, "Des paiements sont enregistrés : supprimez-les avant d'annuler la dépense.");
  await q('UPDATE expenses SET cancelled=TRUE WHERE id=$1', [before.id]);
  await audit(req, 'cancel', 'expenses', before.id, before, { cancelled: true }, reason);
  res.json({ ok: true });
}));

finance.post('/expenses/:id/payments', requirePerm('finance.write'), ah(async (req, res) => {
  const d = parse(z.object({ payment_date: zDate, amount_cents: zCents.min(1, 'Montant strictement positif'), account_id: zId, method: opt(zText(40)), confirm: z.boolean().optional() }), req.body);
  await depOf(req, 'expenses', req.params.id);
  const e = await one<any>('SELECT * FROM expenses WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!e) throw new HttpError(404, 'Dépense introuvable.');
  if (e.cancelled) throw new HttpError(409, 'Dépense annulée.');
  await assertOwned('bank_accounts', d.account_id, cid(req)); await assertPeriodOpen(cid(req), d.payment_date);
  const s = await one<any>('SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM expense_payments WHERE expense_id=$1', [e.id]);
  const cap = e.invoiced_cents ?? e.committed_cents;
  if (s.s + d.amount_cents > cap) throw new HttpError(400, `Paiement supérieur au reste à payer (${(cap - s.s) / 100} MAD).`);
  const row = await tx(async (c) => {
    const a = (await c.query('SELECT name FROM bank_accounts WHERE id=$1 FOR UPDATE', [d.account_id])).rows[0];   // deux paiements simultanés ne dépassent pas ensemble le solde
    const now = (await c.query('SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [e.id])).rows[0]; const paid = Number((await c.query('SELECT COALESCE(SUM(amount_cents),0)::bigint s FROM expense_payments WHERE expense_id=$1', [e.id])).rows[0].s);
    if (now.cancelled || paid + d.amount_cents > amountOf(now)) throw new HttpError(409, 'Cette dépense vient d’être modifiée ou payée : actualisez la page.');
    await assertPayable(req, [now], { amount_cents: d.amount_cents, account_id: d.account_id, account_name: a?.name, date: d.payment_date, today: todayCasablanca(), confirm: d.confirm, db: c });
    const x = (await c.query('INSERT INTO expense_payments(expense_id,payment_date,amount_cents,account_id,method,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [e.id, d.payment_date, d.amount_cents, d.account_id, d.method ?? null, req.user!.id])).rows[0];
    await audit(req, 'create', 'expense_payments', x.id, null, { ...x, expense: e.reference }, null, c); return x;
  });
  res.status(201).json(row);
}));
finance.delete('/payments/:id', requirePerm('finance.write'), ah(async (req, res) => {
  const { reason } = req.body ?? {};
  const x = await one<any>('SELECT p.*, e.validated_at FROM expense_payments p JOIN expenses e ON e.id=p.expense_id WHERE p.id=$1 AND e.club_id=$2', [req.params.id, cid(req)]);
  if (!x) throw new HttpError(404, 'Paiement introuvable.');
  if (x.group_id) throw new HttpError(409, 'Ce paiement fait partie d’un versement réparti entre plusieurs dépenses : annulez-le depuis la commande fournisseur (Store > Achats et fournisseurs).');
  assertCanEditValidated(req, x, reason); await assertPeriodOpen(cid(req), x.payment_date);
  if (await one('SELECT id FROM bank_movements WHERE payment_id=$1', [x.id])) throw new HttpError(409, "Paiement rapproché avec un relevé : annulez d'abord le rapprochement.");
  await q('DELETE FROM expense_payments WHERE id=$1', [x.id]);
  await audit(req, 'delete', 'expense_payments', x.id, x, null, reason);
  res.json({ ok: true });
}));

// =====================================================================  TRÉSORERIE
crud(finance, { path: '/accounts', table: 'bank_accounts', read: 'finance.read', write: 'treasury.write', order: 't.type, t.name', noDelete: true,
  schema: z.object({ name: zText(80).min(2), type: z.enum(['banque', 'caisse']), bank_name: opt(zText(80)), opening_date: zDate, opening_balance_cents: z.number().int(), active: z.boolean().optional() }) });

finance.get('/accounts/:id/restrictions', requirePerm('finance.read'), ah(async (req, res) => {
  await assertOwned('bank_accounts', req.params.id, cid(req));
  res.json(await q('SELECT * FROM account_restrictions WHERE account_id=$1 ORDER BY start_date DESC', [req.params.id]));
}));
finance.post('/accounts/:id/restrictions', requirePerm('treasury.write'), ah(async (req, res) => {
  await assertOwned('bank_accounts', req.params.id, cid(req));
  const d = parse(z.object({ amount_cents: zCents, reason: zText(200).min(3), start_date: zDate, end_date: opt(zDate) }), req.body);
  const row = await one('INSERT INTO account_restrictions(account_id,amount_cents,reason,start_date,end_date) VALUES ($1,$2,$3,$4,$5) RETURNING *', [req.params.id, d.amount_cents, d.reason, d.start_date, d.end_date ?? null]);
  await audit(req, 'create', 'account_restrictions', (row as any).id, null, row);
  res.status(201).json(row);
}));
finance.delete('/restrictions/:id', requirePerm('treasury.write'), ah(async (req, res) => {
  const x = await one('DELETE FROM account_restrictions x USING bank_accounts a WHERE a.id=x.account_id AND a.club_id=$2 AND x.id=$1 RETURNING x.*', [req.params.id, cid(req)]);
  if (!x) throw new HttpError(404, 'Introuvable.');
  await audit(req, 'delete', 'account_restrictions', req.params.id, x, null);
  res.json({ ok: true });
}));

finance.get('/treasury', requirePerm('finance.read'), ah(async (req, res) => {
  const asOf = String(req.query.as_of || todayCasablanca());
  res.json({ as_of: asOf, accounts: await treasuryAt(cid(req), asOf), f1: await kpiF1(cid(req), asOf) });
}));
finance.get('/treasury/forecast', requirePerm('finance.read'), ah(async (req, res) => {
  const g = req.query.granularity === 'mois' ? 'mois' : 'semaine';
  const h = Math.min(Math.max(Number(req.query.horizon) || (g === 'semaine' ? 8 : 6), 1), 24);
  res.json(await treasuryForecast(cid(req), String(req.query.as_of || todayCasablanca()), g, h));
}));

finance.get('/movements', requirePerm('finance.read'), ah(async (req, res) => {
  const p: any[] = [cid(req)]; let w = 'a.club_id=$1';
  if (req.query.account_id) { p.push(req.query.account_id); w += ` AND m.account_id=$${p.length}`; }
  if (req.query.unreconciled === '1') w += ' AND m.receipt_id IS NULL AND m.payment_id IS NULL';
  res.json(await q(`SELECT m.*, a.name account_name, r.reference receipt_ref, e.reference payment_ref FROM bank_movements m JOIN bank_accounts a ON a.id=m.account_id
    LEFT JOIN revenue_receipts rr ON rr.id=m.receipt_id LEFT JOIN revenues r ON r.id=rr.revenue_id
    LEFT JOIN expense_payments ep ON ep.id=m.payment_id LEFT JOIN expenses e ON e.id=ep.expense_id WHERE ${w} ORDER BY m.mv_date DESC, m.id DESC`, p));
}));
finance.post('/movements', requirePerm('treasury.write'), ah(async (req, res) => {
  const d = parse(z.object({ account_id: zId, mv_date: zDate, label: zText(200).min(2), amount_cents: z.number().int().refine((v) => v !== 0, 'Montant non nul'), external_ref: opt(zText(60)) }), req.body);
  await assertOwned('bank_accounts', d.account_id, cid(req)); await assertPeriodOpen(cid(req), d.mv_date);
  const row = await one('INSERT INTO bank_movements(account_id,mv_date,label,amount_cents,external_ref) VALUES ($1,$2,$3,$4,$5) RETURNING *', [d.account_id, d.mv_date, d.label, d.amount_cents, d.external_ref ?? null]);
  await audit(req, 'create', 'bank_movements', (row as any).id, null, row);
  res.status(201).json(row);
}));
finance.delete('/movements/:id', requirePerm('treasury.write'), ah(async (req, res) => {
  const m = await one<any>('SELECT m.* FROM bank_movements m JOIN bank_accounts a ON a.id=m.account_id WHERE m.id=$1 AND a.club_id=$2', [req.params.id, cid(req)]);
  if (!m) throw new HttpError(404, 'Mouvement introuvable.');
  if (m.receipt_id || m.payment_id) throw new HttpError(409, "Mouvement rapproché : annulez d'abord le rapprochement.");
  await assertPeriodOpen(cid(req), m.mv_date);
  await q('DELETE FROM bank_movements WHERE id=$1', [m.id]);
  await audit(req, 'delete', 'bank_movements', m.id, m, null);
  res.json({ ok: true });
}));

// Rapprochement : suggestions (même compte, même montant, ±10 jours)
finance.get('/reconciliation', requirePerm('finance.read'), ah(async (req, res) => {
  const accountId = Number(req.query.account_id);
  await assertOwned('bank_accounts', accountId, cid(req));
  const movements = await q<any>('SELECT * FROM bank_movements WHERE account_id=$1 AND receipt_id IS NULL AND payment_id IS NULL ORDER BY mv_date', [accountId]);
  const receipts = await q<any>(`SELECT rr.id, rr.receipt_date d, rr.amount_cents, r.reference, tp.name tiers FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id LEFT JOIN third_parties tp ON tp.id=r.third_party_id
    WHERE rr.account_id=$1 AND NOT r.cancelled AND rr.kind<>'compensation' AND NOT EXISTS (SELECT 1 FROM bank_movements m WHERE m.receipt_id=rr.id) ORDER BY rr.receipt_date`, [accountId]);
  // un versement réparti entre plusieurs dépenses = une seule ligne, du montant débité
  const payments = await q<any>(`SELECT COALESCE(ep.group_id, ep.id) id, MIN(ep.payment_date) d, SUM(ep.amount_cents)::bigint amount_cents, string_agg(e.reference, ', ' ORDER BY e.id) reference, MIN(tp.name) tiers FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id LEFT JOIN third_parties tp ON tp.id=e.third_party_id
    WHERE ep.account_id=$1 AND NOT e.cancelled AND NOT EXISTS (SELECT 1 FROM bank_movements m WHERE m.payment_id=COALESCE(ep.group_id, ep.id)) GROUP BY 1 ORDER BY 2, 1`, [accountId]);
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
  const suggestions = movements.map((m) => {
    // sortie d'argent : paiement d'une dépense ou remboursement d'un client du Store (encaissement négatif)
    const pool = [...receipts.filter((r) => r.amount_cents === m.amount_cents).map((r) => ({ ...r, kind: 'receipt' })), ...payments.filter((p) => p.amount_cents === -m.amount_cents).map((p) => ({ ...p, kind: 'payment' }))];
    const best = pool.filter((x) => days(x.d, m.mv_date) <= 10).sort((a, b) => days(a.d, m.mv_date) - days(b.d, m.mv_date))[0];
    return best ? { movement_id: m.id, kind: best.kind, target_id: best.id, reference: best.reference } : null;
  }).filter(Boolean);
  res.json({ movements, receipts, payments, suggestions });
}));
finance.post('/movements/:id/reconcile', requirePerm('treasury.write'), ah(async (req, res) => {
  const d = parse(z.object({ receipt_id: opt(zId), payment_id: opt(zId) }), req.body);
  const m = await one<any>('SELECT m.* FROM bank_movements m JOIN bank_accounts a ON a.id=m.account_id WHERE m.id=$1 AND a.club_id=$2', [req.params.id, cid(req)]);
  if (!m) throw new HttpError(404, 'Mouvement introuvable.');
  if (m.receipt_id || m.payment_id) throw new HttpError(409, 'Mouvement déjà rapproché.');
  if (!!d.receipt_id === !!d.payment_id) throw new HttpError(400, 'Indiquez un encaissement OU un paiement.');
  if (d.receipt_id) {
    const r = await one<any>('SELECT rr.* FROM revenue_receipts rr JOIN revenues v ON v.id=rr.revenue_id WHERE rr.id=$1 AND v.club_id=$2', [d.receipt_id, cid(req)]);
    if (!r) throw new HttpError(404, 'Encaissement introuvable.');
    if (r.account_id !== m.account_id || r.amount_cents !== m.amount_cents) throw new HttpError(400, 'Compte ou montant différent : rapprochement refusé.');
  } else {
    const p = await one<any>('SELECT ep.id, ep.account_id, (SELECT SUM(amount_cents) FROM expense_payments g WHERE g.id=ep.id OR g.group_id=ep.id)::bigint amount_cents FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id WHERE ep.id=$1 AND COALESCE(ep.group_id, ep.id)=ep.id AND e.club_id=$2', [d.payment_id, cid(req)]);
    if (!p) throw new HttpError(404, 'Paiement introuvable.');
    if (p.account_id !== m.account_id || p.amount_cents !== -m.amount_cents) throw new HttpError(400, 'Compte ou montant différent : rapprochement refusé.');
  }
  const row = await one('UPDATE bank_movements SET receipt_id=$2, payment_id=$3, reconciled_by=$4, reconciled_at=now() WHERE id=$1 RETURNING *', [m.id, d.receipt_id ?? null, d.payment_id ?? null, req.user!.id]);
  await audit(req, 'reconcile', 'bank_movements', m.id, m, row);
  res.json(row);
}));
finance.post('/movements/:id/unreconcile', requirePerm('treasury.write'), ah(async (req, res) => {
  const m = await one<any>('SELECT m.* FROM bank_movements m JOIN bank_accounts a ON a.id=m.account_id WHERE m.id=$1 AND a.club_id=$2', [req.params.id, cid(req)]);
  if (!m) throw new HttpError(404, 'Mouvement introuvable.');
  await assertPeriodOpen(cid(req), m.mv_date);
  const row = await one('UPDATE bank_movements SET receipt_id=NULL, payment_id=NULL, reconciled_by=NULL, reconciled_at=NULL WHERE id=$1 RETURNING *', [m.id]);
  await audit(req, 'unreconcile', 'bank_movements', m.id, m, row);
  res.json(row);
}));

// =====================================================================  CONTRATS / ENGAGEMENTS
crud(finance, { path: '/contracts', table: 'contracts', read: 'contracts.read', write: 'contracts.write', order: 't.end_date NULLS LAST, t.id DESC', filters: ['type', 'status'], noDelete: true,
  select: `SELECT t.*, tp.name third_party_name,
    CASE WHEN t.direction='recette' THEN (SELECT COALESCE(SUM(x.amount_cents),0) FROM revenue_receipts x JOIN revenues r ON r.id=x.revenue_id WHERE r.contract_id=t.id AND NOT r.cancelled)
         ELSE (SELECT COALESCE(SUM(x.amount_cents),0) FROM expense_payments x JOIN expenses e ON e.id=x.expense_id WHERE e.contract_id=t.id AND NOT e.cancelled) END::bigint settled_cents,
    CASE WHEN t.direction='recette' THEN (SELECT MIN(r.due_date) FROM revenues r WHERE r.contract_id=t.id AND NOT r.cancelled AND r.due_cents > COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id),0))
         ELSE (SELECT MIN(e.due_date) FROM expenses e WHERE e.contract_id=t.id AND NOT e.cancelled AND COALESCE(e.invoiced_cents,e.committed_cents) > COALESCE((SELECT SUM(amount_cents) FROM expense_payments x WHERE x.expense_id=e.id),0)) END next_due
    FROM contracts t LEFT JOIN third_parties tp ON tp.id=t.third_party_id`,
  schema: z.object({ type: z.enum(['sponsoring', 'joueur', 'staff', 'fournisseur', 'subvention', 'autre']), title: zText(150).min(2), third_party_id: opt(zId), direction: z.enum(['recette', 'depense']),
    start_date: zDate, end_date: opt(zDate), renewal_date: opt(zDate), total_cents: zCents, signed_on: opt(zDate), status: z.enum(['en_negociation', 'actif', 'termine', 'resilie']).optional(), attachment_id: opt(zId), notes: opt(zText(1000)) }) });

export { userCan };
