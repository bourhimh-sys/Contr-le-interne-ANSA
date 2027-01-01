import { Router } from 'express';
import { forcedScope, maskBoard } from '../lib/scope.js';
import { z } from 'zod';
import { q, one } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError } from '../lib/http.js';
import { zDate, zId, opt, zText } from '../lib/crud.js';
import { kpiBoard, monthlySeries, getSeason, receiptsSum } from '../lib/kpi.js';
import { runAlerts } from '../lib/alerts.js';
import { todayCasablanca, monthStart, monthEnd } from '../lib/kpi-core.js';

export const pilotage = Router();
const cid = (req: any) => req.user!.club_id as number;

async function resolveSeason(req: any) {
  const today = todayCasablanca();
  const id = req.query.season_id ? Number(req.query.season_id)
    : (await one<any>(`SELECT id FROM seasons WHERE club_id=$1 ORDER BY (start_date<=$2 AND end_date>=$2) DESC, start_date DESC LIMIT 1`, [cid(req), today]))?.id;
  if (!id) throw new HttpError(404, "Aucune saison n'est paramétrée. Créez une saison dans Paramètres.");
  const season = await getSeason(cid(req), id);
  if (!season) throw new HttpError(404, 'Saison introuvable.');
  let month = String(req.query.month || today);
  if (month < season.start_date) month = season.start_date;
  if (month > season.end_date) month = season.end_date;
  return { season, month: monthStart(month) };
}

// ------------------------------------------------------------ Tableau de bord
pilotage.get('/dashboard', requirePerm('dashboard.read'), ah(async (req, res) => {
  const { season, month } = await resolveSeason(req);
  const f = await forcedScope(req, req.query.department_id, req.query.team_id);
  if (!f.restricted) await runAlerts(cid(req), req.user!.id, todayCasablanca()).catch(() => null);
  const scope = { clubId: cid(req), seasonId: season.id, departmentId: f.departmentId };
  const board0 = await kpiBoard(scope, month, { teamId: f.restricted ? f.teamId : null });
  const board = f.restricted ? maskBoard(board0) : board0;
  const dq = f.restricted ? ` AND x_.department_id = ${Number(f.departmentId)}` : '';
  const cumEnd = monthEnd(month) < season.end_date ? monthEnd(month) : season.end_date;
  const series = await monthlySeries(scope, season, month);
  const bySource = await q(`SELECT c.name, COALESCE(SUM(rr.amount_cents),0)::bigint encaisse FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id JOIN categories c ON c.id=r.category_id
    WHERE r.club_id=$1 AND NOT r.cancelled AND rr.receipt_date BETWEEN $2 AND $3${dq.replace('x_', 'r')} GROUP BY c.name ORDER BY 2 DESC`, [cid(req), season.start_date, cumEnd]);
  const byCategory = await q(`SELECT c.name, COALESCE(SUM(e.invoiced_cents),0)::bigint comptabilise FROM expenses e JOIN categories c ON c.id=e.category_id
    WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoice_date BETWEEN $2 AND $3${dq.replace('x_', 'e')} GROUP BY c.name ORDER BY 2 DESC`, [cid(req), season.start_date, cumEnd]);
  const receivables = await one<any>(`SELECT COALESCE(SUM(GREATEST(r.due_cents - COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id AND x.receipt_date<=$2),0),0)),0)::bigint rest,
      COUNT(*) FILTER (WHERE r.due_cents > COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id AND x.receipt_date<=$2),0))::int n
    FROM revenues r WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.op_date<=$2${dq.replace('x_', 'r')}`, [cid(req), board.asOf]);
  const alerts = await q(`SELECT a.*, u.full_name responsible_name FROM alerts a LEFT JOIN users u ON u.id=a.responsible_user_id WHERE a.club_id=$1 AND a.status IN ('ouverte','en_cours')
    ORDER BY CASE a.priority WHEN 'haute' THEN 0 WHEN 'moyenne' THEN 1 ELSE 2 END, a.detected_at DESC LIMIT 10`, [cid(req)]);
  const alertCount = await one<any>(`SELECT COUNT(*)::int n FROM alerts WHERE club_id=$1 AND status IN ('ouverte','en_cours')`, [cid(req)]);
  const lateActions = await q(`SELECT id,title,responsible,due_date,status,is_corrective FROM actions WHERE club_id=$1 AND status IN ('planifiee','en_cours') AND due_date < $2 ORDER BY due_date LIMIT 10`, [cid(req), todayCasablanca()]);
  const updated = await one<any>(`SELECT
      (SELECT MAX(created_at) FROM revenues WHERE club_id=$1) revenues,
      (SELECT MAX(rr.created_at) FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE r.club_id=$1) receipts,
      (SELECT MAX(created_at) FROM expenses WHERE club_id=$1) expenses,
      (SELECT MAX(ep.created_at) FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id WHERE e.club_id=$1) payments,
      (SELECT MAX(m.created_at) FROM bank_movements m JOIN bank_accounts a ON a.id=m.account_id WHERE a.club_id=$1) movements,
      (SELECT MAX(bv.approved_at) FROM budget_versions bv JOIN budgets b ON b.id=bv.budget_id WHERE b.club_id=$1) budget,
      (SELECT MAX(m.match_date) FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE c.club_id=$1) matches`, [cid(req)]);
  const monthReceipts = await receiptsSum(scope, { start: month, end: monthEnd(month) });
  if (f.restricted) return res.json({ ...board, series, by_source: bySource, by_category: byCategory, receivables, alerts: [], alert_count: 0, late_actions: [], updated: { ...updated, movements: null, budget: null }, month_receipts: monthReceipts, scope: { department_id: f.departmentId, team_id: f.teamId } });
  res.json({ ...board, series, by_source: bySource, by_category: byCategory, receivables, alerts, alert_count: alertCount.n, late_actions: lateActions, updated, month_receipts: monthReceipts });
}));

// ------------------------------------------------------------ KPI
pilotage.get('/kpis', requirePerm('kpi.read'), ah(async (req, res) => {
  const { season, month } = await resolveSeason(req);
  const refDef = req.query.ref_def === 'moyen' ? 'moyen' : 'debut_periode';
  const f = await forcedScope(req, req.query.department_id, req.query.team_id);
  const board = await kpiBoard({ clubId: cid(req), seasonId: season.id, departmentId: f.departmentId }, month, { teamId: f.teamId, refDef });
  res.json(f.restricted ? { ...maskBoard(board), scope: { department_id: f.departmentId, team_id: f.teamId } } : board);
}));

pilotage.put('/kpi-definitions/:id', requirePerm('settings.manage'), ah(async (req, res) => {
  const d = parse(z.object({ name: zText(120), definition: zText(1000), interpretation: opt(zText(1000)), responsible: opt(zText(120)), source: zText(300), active: z.boolean(),
    direction: z.enum(['hausse_favorable', 'baisse_favorable', 'neutre']), variance_mode: z.enum(['valeur', 'points', 'pourcentage']) }).partial(), req.body);
  const before = await one('SELECT * FROM kpi_definitions WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'KPI introuvable.');
  const keys = Object.keys(d);
  const row = await one(`UPDATE kpi_definitions SET ${keys.map((k, i) => `${k}=$${i + 3}`).join(',')} WHERE id=$1 AND club_id=$2 RETURNING *`, [req.params.id, cid(req), ...keys.map((k) => (d as any)[k])]);
  await audit(req, 'update', 'kpi_definitions', req.params.id, before, row);
  res.json(row);
}));

// Objectifs : proposés puis approuvés, historique conservé
pilotage.get('/kpi-targets', requirePerm('kpi.read'), ah(async (req, res) => {
  res.json(await q(`SELECT t.*, s.label season_label, up.full_name proposed_by_name, ua.full_name approved_by_name FROM kpi_targets t JOIN seasons s ON s.id=t.season_id
    LEFT JOIN users up ON up.id=t.proposed_by LEFT JOIN users ua ON ua.id=t.approved_by WHERE t.club_id=$1 ${req.query.kpi_code ? 'AND t.kpi_code=$2' : ''} ORDER BY t.proposed_at DESC`,
    [cid(req), ...(req.query.kpi_code ? [req.query.kpi_code] : [])]));
}));
pilotage.post('/kpi-targets', requirePerm('kpi.target.propose'), ah(async (req, res) => {
  const d = parse(z.object({ kpi_code: zText(10), season_id: zId, target_value: z.number().finite(), rationale: zText(1000).min(5, "Justification de l'objectif obligatoire") }), req.body);
  if (!(await one('SELECT 1 FROM kpi_definitions WHERE club_id=$1 AND code=$2', [cid(req), d.kpi_code]))) throw new HttpError(400, 'KPI inconnu.');
  if (!(await one('SELECT 1 FROM seasons WHERE club_id=$1 AND id=$2', [cid(req), d.season_id]))) throw new HttpError(400, 'Saison inconnue.');
  const row = await one(`INSERT INTO kpi_targets(club_id,kpi_code,season_id,target_value,rationale,proposed_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [cid(req), d.kpi_code, d.season_id, d.target_value, d.rationale, req.user!.id]);
  await audit(req, 'create', 'kpi_targets', (row as any).id, null, row);
  res.status(201).json(row);
}));
pilotage.post('/kpi-targets/:id/:decision', requirePerm('kpi.target.approve'), ah(async (req, res) => {
  if (!['approve', 'reject'].includes(String(req.params.decision))) throw new HttpError(404, 'Action inconnue.');
  const t = await one<any>(`SELECT * FROM kpi_targets WHERE id=$1 AND club_id=$2 AND status='propose'`, [req.params.id, cid(req)]);
  if (!t) throw new HttpError(409, 'Objectif introuvable ou déjà traité.');
  if (req.params.decision === 'approve') {
    await q(`UPDATE kpi_targets SET status='remplace' WHERE club_id=$1 AND kpi_code=$2 AND season_id=$3 AND status='approuve'`, [cid(req), t.kpi_code, t.season_id]);
    await q(`UPDATE kpi_targets SET status='approuve', approved_by=$2, approved_at=now() WHERE id=$1`, [t.id, req.user!.id]);
  } else await q(`UPDATE kpi_targets SET status='rejete', approved_by=$2, approved_at=now() WHERE id=$1`, [t.id, req.user!.id]);
  await audit(req, String(req.params.decision), 'kpi_targets', t.id, { status: 'propose' }, { status: req.params.decision === 'approve' ? 'approuve' : 'rejete' });
  res.json({ ok: true });
}));

pilotage.put('/kpi-reviews', requirePerm('kpi.review'), ah(async (req, res) => {
  const d = parse(z.object({ kpi_code: zText(10), month: zDate, comment: opt(zText(2000)), corrective_action: opt(zText(2000)), validation_status: z.enum(['a_valider', 'valide', 'conteste']) }), req.body);
  const m = monthStart(d.month);
  const before = await one('SELECT * FROM kpi_reviews WHERE club_id=$1 AND kpi_code=$2 AND month=$3', [cid(req), d.kpi_code, m]);
  const validated = d.validation_status === 'valide';
  const row = await one(`INSERT INTO kpi_reviews(club_id,kpi_code,month,comment,corrective_action,validation_status,validated_by,validated_at,updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (club_id,kpi_code,month) DO UPDATE SET comment=EXCLUDED.comment, corrective_action=EXCLUDED.corrective_action,
    validation_status=EXCLUDED.validation_status, validated_by=EXCLUDED.validated_by, validated_at=EXCLUDED.validated_at, updated_by=EXCLUDED.updated_by, updated_at=now() RETURNING *`,
    [cid(req), d.kpi_code, m, d.comment ?? null, d.corrective_action ?? null, d.validation_status, validated ? req.user!.id : null, validated ? new Date() : null, req.user!.id]);
  await audit(req, validated ? 'validate' : 'update', 'kpi_reviews', `${d.kpi_code}:${m}`, before ?? null, row);
  res.json(row);
}));

// ------------------------------------------------------------ Alertes
const ruleSchema = z.object({
  type: z.enum(['tresorerie_min', 'depassement_budget', 'creance_echue', 'dette_echue', 'contrat_echeance', 'ecart_prevision', 'rapport_retard', 'action_retard', 'kpi_seuil']),
  label: zText(150).min(3), kpi_code: opt(zText(20)), threshold: opt(z.number().finite()), comparator: opt(z.enum(['<', '<=', '>', '>='])), days: opt(z.number().int().min(0).max(3650)),
  priority: z.enum(['haute', 'moyenne', 'basse']), responsible_user_id: opt(zId), active: z.boolean().optional(),
});
function checkRule(d: any) {
  const needT = ['tresorerie_min', 'depassement_budget', 'ecart_prevision', 'kpi_seuil'];
  if (needT.includes(d.type) && d.threshold == null) throw new HttpError(400, 'Ce type de règle exige un seuil défini par le club.');
  if (['ecart_prevision', 'kpi_seuil'].includes(d.type) && !d.kpi_code) throw new HttpError(400, 'Indiquez le KPI surveillé.');
}
pilotage.get('/alert-rules', requirePerm('alerts.read'), ah(async (req, res) => {
  res.json(await q('SELECT r.*, u.full_name responsible_name FROM alert_rules r LEFT JOIN users u ON u.id=r.responsible_user_id WHERE r.club_id=$1 ORDER BY r.id', [cid(req)]));
}));
pilotage.post('/alert-rules', requirePerm('alerts.rules'), ah(async (req, res) => {
  const d = parse(ruleSchema, req.body); checkRule(d);
  const row = await one(`INSERT INTO alert_rules(club_id,type,label,kpi_code,threshold,comparator,days,priority,responsible_user_id,active,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [cid(req), d.type, d.label, d.kpi_code ?? null, d.threshold ?? null, d.comparator ?? null, d.days ?? null, d.priority, d.responsible_user_id ?? null, d.active ?? true, req.user!.id]);
  await audit(req, 'create', 'alert_rules', (row as any).id, null, row);
  res.status(201).json(row);
}));
pilotage.put('/alert-rules/:id', requirePerm('alerts.rules'), ah(async (req, res) => {
  const d = parse(ruleSchema, req.body); checkRule(d);
  const before = await one('SELECT * FROM alert_rules WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'Règle introuvable.');
  const row = await one(`UPDATE alert_rules SET type=$3,label=$4,kpi_code=$5,threshold=$6,comparator=$7,days=$8,priority=$9,responsible_user_id=$10,active=$11 WHERE id=$1 AND club_id=$2 RETURNING *`,
    [req.params.id, cid(req), d.type, d.label, d.kpi_code ?? null, d.threshold ?? null, d.comparator ?? null, d.days ?? null, d.priority, d.responsible_user_id ?? null, d.active ?? true]);
  await audit(req, 'update', 'alert_rules', req.params.id, before, row);
  res.json(row);
}));

pilotage.post('/alerts/run', requirePerm('alerts.read'), ah(async (req, res) => {
  res.json(await runAlerts(cid(req), req.user!.id, String(req.body?.date || todayCasablanca())));
}));
pilotage.get('/alerts', requirePerm('alerts.read'), ah(async (req, res) => {
  const p: any[] = [cid(req)]; let w = 'a.club_id=$1';
  if (req.query.status) { p.push(req.query.status); w += ` AND a.status=$${p.length}`; }
  res.json(await q(`SELECT a.*, r.label rule_label, r.type rule_type, u.full_name responsible_name FROM alerts a LEFT JOIN alert_rules r ON r.id=a.rule_id LEFT JOIN users u ON u.id=a.responsible_user_id
    WHERE ${w} ORDER BY CASE a.status WHEN 'ouverte' THEN 0 WHEN 'en_cours' THEN 1 ELSE 2 END, CASE a.priority WHEN 'haute' THEN 0 WHEN 'moyenne' THEN 1 ELSE 2 END, a.detected_at DESC`, p));
}));
pilotage.get('/alerts/:id/history', requirePerm('alerts.read'), ah(async (req, res) => {
  if (!(await one('SELECT 1 FROM alerts WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]))) throw new HttpError(404, 'Alerte introuvable.');
  res.json(await q('SELECT h.*, u.full_name user_name FROM alert_history h LEFT JOIN users u ON u.id=h.user_id WHERE alert_id=$1 ORDER BY at', [req.params.id]));
}));
pilotage.put('/alerts/:id', requirePerm('alerts.manage'), ah(async (req, res) => {
  const d = parse(z.object({ status: z.enum(['ouverte', 'en_cours', 'resolue', 'ignoree']), action: opt(zText(2000)), responsible_user_id: opt(zId), due_date: opt(zDate), comment: opt(zText(1000)) }), req.body);
  const before = await one<any>('SELECT * FROM alerts WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!before) throw new HttpError(404, 'Alerte introuvable.');
  if (d.status === 'ignoree' && (!d.comment || d.comment.length < 5)) throw new HttpError(400, "Un commentaire justifiant le classement sans suite est obligatoire.");
  const row = await one<any>(`UPDATE alerts SET status=$2, action=$3, responsible_user_id=$4, due_date=$5, resolved_at=CASE WHEN $2 IN ('resolue','ignoree') THEN now() ELSE NULL END WHERE id=$1 RETURNING *`,
    [before.id, d.status, d.action ?? before.action, d.responsible_user_id ?? before.responsible_user_id, d.due_date ?? before.due_date]);
  const change: any = {};
  for (const k of ['status', 'action', 'responsible_user_id', 'due_date']) if (String(before[k] ?? '') !== String(row[k] ?? '')) change[k] = { avant: before[k], apres: row[k] };
  if (d.comment) change.commentaire = d.comment;
  await q('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [before.id, req.user!.id, JSON.stringify(change)]);
  await audit(req, 'update', 'alerts', before.id, before, row, d.comment);
  res.json(row);
}));
// Création d'une action corrective à partir d'une alerte
pilotage.post('/alerts/:id/action', requirePerm('governance.write'), ah(async (req, res) => {
  const a = await one<any>('SELECT * FROM alerts WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]);
  if (!a) throw new HttpError(404, 'Alerte introuvable.');
  const d = parse(z.object({ title: zText(200).min(3), responsible: zText(120).min(2), responsible_user_id: opt(zId), due_date: zDate, expected_result: opt(zText(1000)) }), req.body);
  const row = await one<any>(`INSERT INTO actions(club_id,title,strategic_objective,responsible,responsible_user_id,decision_date,due_date,expected_result,is_corrective,alert_id,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$10) RETURNING *`, [cid(req), d.title, `Correction : ${a.reason}`.slice(0, 500), d.responsible, d.responsible_user_id ?? null, todayCasablanca(), d.due_date, d.expected_result ?? null, a.id, req.user!.id]);
  await q(`UPDATE alerts SET status='en_cours', action=$2 WHERE id=$1`, [a.id, d.title]);
  await q('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [a.id, req.user!.id, JSON.stringify({ action_corrective_creee: row.id, titre: d.title })]);
  await audit(req, 'create', 'actions', row.id, null, row);
  res.status(201).json(row);
}));
