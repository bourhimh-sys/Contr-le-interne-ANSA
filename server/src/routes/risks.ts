// Management des risques : registre, évaluation, plans de traitement, KRI, alertes à examiner, incidents et crises, tableau de bord, exports.
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { q, one, tx } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError, userCan } from '../lib/http.js';
import { zDate, zId, opt, zText } from '../lib/crud.js';
import { storeAttachment, readAttachment } from '../lib/storage.js';
import { scopeOf } from '../lib/scope.js';
import { addDays, todayCasablanca, monthStart } from '../lib/kpi-core.js';
import {
  ensureRiskSetup, riskSettings, loadRisks, decorate, nextCode, kriBoard, refreshKris, signalKri, riskDashboard, riskNotifications, scopeSql,
  STATUSES, STRATEGIES, PROBABILITY, IMPACT, LEVELS, SEVERITIES, FAMILIES, ROLE_FAMILIES, KRI_STATUS, score,
} from '../lib/risks.js';

export const risks = Router();
const cid = (req: any) => req.user!.club_id as number;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const level15 = z.number().int().min(1).max(5);
const txt = (n = 4000) => opt(zText(n));

// Accès à tout le club (KRI, alertes) : refusé aux comptes limités à des départements
async function clubWide(req: any) {
  const s = await scopeOf(req);
  if (s) throw new HttpError(403, 'Réservé aux comptes ayant accès à tout le club (les KRI et les alertes portent sur l’ensemble du club).');
}
async function riskRow(req: any, id: any, c?: any) {
  if (!/^\d+$/.test(String(id))) throw new HttpError(404, 'Risque introuvable.');
  const prm: any[] = [Number(id), cid(req)]; const scope = await scopeOf(req, c ?? undefined);
  const r = c ? (await c.query(`SELECT * FROM risks r WHERE r.id=$1 AND r.club_id=$2${scopeSql('r', scope, prm)}`, prm)).rows[0]
    : await one<any>(`SELECT * FROM risks r WHERE r.id=$1 AND r.club_id=$2${scopeSql('r', scope, prm)}`, prm);
  if (!r) throw new HttpError(404, 'Risque introuvable.');
  return r;
}

// ------------------------------------------------------------ Référentiels
risks.get('/risks/meta', requirePerm('risk.read'), ah(async (req: any, res) => {
  await ensureRiskSetup(cid(req));
  const scope = await scopeOf(req); const prm: any[] = [cid(req)];
  res.json({
    settings: await riskSettings(cid(req)),
    categories: await q('SELECT * FROM risk_categories WHERE club_id=$1 ORDER BY sort, name', [cid(req)]),
    users: await q(`SELECT id, full_name, role FROM users WHERE club_id=$1 AND active AND deleted_at IS NULL ORDER BY full_name`, [cid(req)]),
    departments: await q(`SELECT id, name FROM departments d WHERE club_id=$1${scope ? ` AND id = ANY($2::int[])` : ''} ORDER BY name`, scope ? [...prm, scope.deps] : prm),
    statuses: STATUSES, strategies: STRATEGIES, probability: PROBABILITY, impact: IMPACT, levels: LEVELS, severities: SEVERITIES, families: FAMILIES, kri_status: KRI_STATUS,
    my_families: ROLE_FAMILIES[req.user.role] ?? null, restricted: !!scope,
  });
}));

const settingsSchema = z.object({ low_max: z.number().int().min(1).max(23), moderate_max: z.number().int().min(2).max(24), review_months: z.number().int().min(1).max(24), action_warning_days: z.number().int().min(1).max(90) })
  .refine((v) => v.moderate_max > v.low_max, { message: 'Le seuil « modéré » doit être supérieur au seuil « faible ».' });
risks.put('/risks/settings', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(settingsSchema, req.body); const before = await riskSettings(cid(req));
  const row = await one(`UPDATE risk_settings SET low_max=$2, moderate_max=$3, review_months=$4, action_warning_days=$5, updated_by=$6, updated_at=now() WHERE club_id=$1 RETURNING *`,
    [cid(req), d.low_max, d.moderate_max, d.review_months, d.action_warning_days, req.user.id]);
  await audit(req, 'update', 'risk_settings', cid(req), before, row);
  res.json(row);
}));
const catSchema = z.object({ code: zText(12).min(2).regex(/^[A-Z0-9_-]+$/, 'Code en majuscules, sans espace'), name: zText(150).min(3), family: z.enum(Object.keys(FAMILIES) as [string, ...string[]]), description: txt(500), active: z.boolean().optional(), sort: z.number().int().optional() });
risks.post('/risks/categories', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(catSchema, req.body); await ensureRiskSetup(cid(req));
  if (await one('SELECT 1 FROM risk_categories WHERE club_id=$1 AND code=$2', [cid(req), d.code])) throw new HttpError(409, 'Ce code de catégorie existe déjà.');
  const row = await one(`INSERT INTO risk_categories(club_id,code,name,family,description,active,sort) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [cid(req), d.code, d.name, d.family, d.description ?? null, d.active ?? true, d.sort ?? 100]);
  await audit(req, 'create', 'risk_categories', (row as any).id, null, row); res.status(201).json(row);
}));
risks.put('/risks/categories/:id', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(catSchema, req.body);
  const before = await one<any>('SELECT * FROM risk_categories WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!before) throw new HttpError(404, 'Catégorie introuvable.');
  if (d.code !== before.code && await one('SELECT 1 FROM risk_categories WHERE club_id=$1 AND code=$2', [cid(req), d.code])) throw new HttpError(409, 'Ce code de catégorie existe déjà.');
  const row = await one(`UPDATE risk_categories SET code=$2, name=$3, family=$4, description=$5, active=$6, sort=$7 WHERE id=$1 RETURNING *`, [before.id, d.code, d.name, d.family, d.description ?? null, d.active ?? before.active, d.sort ?? before.sort]);
  await audit(req, 'update', 'risk_categories', before.id, before, row); res.json(row);
}));

// ------------------------------------------------------------ Registre
const riskSchema = z.object({
  title: zText(200).min(3, 'Intitulé trop court'), description: txt(), subcategory: txt(200), origin: z.enum(['interne', 'externe']),
  causes: txt(), consequences: txt(), strategic_objective: txt(500), is_strategic: z.boolean().optional(),
  identified_on: zDate, owner_user_id: opt(zId), owner_name: txt(150), department_id: opt(zId),
  category_ids: z.array(zId).min(1, 'Choisissez au moins une catégorie.').max(10), primary_category_id: opt(zId),
  inherent_probability: opt(level15), inherent_impact: opt(level15), existing_controls: txt(), proposed_measures: txt(),
  residual_probability: opt(level15), residual_impact: opt(level15), treatment_strategy: opt(z.enum(['evitement', 'reduction', 'transfert', 'acceptation'])),
  next_review_on: opt(zDate), status: z.enum(Object.keys(STATUSES) as [string, ...string[]]).optional(), assessment_comment: txt(1000),
}).superRefine((v, ctx) => {
  if ((v.inherent_probability == null) !== (v.inherent_impact == null)) ctx.addIssue({ code: 'custom', path: ['inherent_impact'], message: 'Renseignez à la fois la probabilité et l’impact du risque inhérent.' });
  if ((v.residual_probability == null) !== (v.residual_impact == null)) ctx.addIssue({ code: 'custom', path: ['residual_impact'], message: 'Renseignez à la fois la probabilité et l’impact du risque résiduel.' });
  if (v.residual_probability != null && v.inherent_probability == null) ctx.addIssue({ code: 'custom', path: ['residual_probability'], message: 'Évaluez d’abord le risque inhérent.' });
  const i = score(v.inherent_probability, v.inherent_impact), r = score(v.residual_probability, v.residual_impact);
  if (i != null && r != null && r > i) ctx.addIssue({ code: 'custom', path: ['residual_impact'], message: `Le risque résiduel (${r}) ne peut pas dépasser le risque inhérent (${i}) : les mesures de maîtrise ne l’augmentent pas.` });
  if (v.primary_category_id && !v.category_ids.includes(v.primary_category_id)) ctx.addIssue({ code: 'custom', path: ['primary_category_id'], message: 'La catégorie principale doit faire partie des catégories choisies.' });
});
type RiskInput = z.infer<typeof riskSchema>;

async function checkRefs(req: any, d: RiskInput, c: any) {
  const scope = await scopeOf(req, c);
  const cats = (await c.query('SELECT id FROM risk_categories WHERE club_id=$1 AND id = ANY($2::int[])', [cid(req), d.category_ids])).rows;
  if (cats.length !== new Set(d.category_ids).size) throw new HttpError(400, 'Catégorie invalide.');
  if (d.owner_user_id && !(await c.query('SELECT 1 FROM users WHERE id=$1 AND club_id=$2', [d.owner_user_id, cid(req)])).rows[0]) throw new HttpError(400, 'Responsable invalide.');
  if (d.department_id && !(await c.query('SELECT 1 FROM departments WHERE id=$1 AND club_id=$2', [d.department_id, cid(req)])).rows[0]) throw new HttpError(400, 'Département invalide.');
  if (scope && (!d.department_id || !scope.deps.includes(d.department_id))) throw new HttpError(403, 'Rattachez le risque à l’un de vos départements.');
  if (d.status === 'cloture' && !userCan(req, 'risk.validate')) throw new HttpError(403, 'La clôture d’un risque est réservée aux personnes habilitées à valider.');
  if (!d.owner_user_id && !d.owner_name) throw new HttpError(400, 'Désignez le responsable du risque.');
}
async function saveCategories(c: any, riskId: number, ids: number[], primary: number | null | undefined) {
  await c.query('DELETE FROM risk_category_links WHERE risk_id=$1', [riskId]);
  const p = primary ?? ids[0];
  for (const id of Array.from(new Set(ids))) await c.query('INSERT INTO risk_category_links(risk_id,category_id,is_primary) VALUES ($1,$2,$3)', [riskId, id, id === p]);
}
const FIELDS = ['title', 'description', 'subcategory', 'origin', 'causes', 'consequences', 'strategic_objective', 'is_strategic', 'identified_on', 'owner_user_id', 'owner_name', 'department_id',
  'inherent_probability', 'inherent_impact', 'existing_controls', 'proposed_measures', 'residual_probability', 'residual_impact', 'treatment_strategy', 'next_review_on', 'status'] as const;
const evalChanged = (a: any, b: any) => ['inherent_probability', 'inherent_impact', 'residual_probability', 'residual_impact'].some((k) => (a[k] ?? null) !== (b[k] ?? null));

export async function createRisk(req: any, d: RiskInput, c: any, source: { kind: 'manuel' | 'alerte' | 'incident'; alert_id?: number | null } = { kind: 'manuel' }) {
  await checkRefs(req, d, c);
  const st = (await c.query('SELECT * FROM risk_settings WHERE club_id=$1', [cid(req)])).rows[0];
  const evaluated = d.inherent_probability != null;
  const vals: any = { ...d, is_strategic: d.is_strategic ?? false, status: d.status ?? (evaluated ? 'a_traiter' : 'identifie'),
    next_review_on: d.next_review_on ?? (evaluated ? addDays(d.identified_on, st.review_months * 30) : null) };
  const code = await nextCode(c, 'risks', cid(req), 'RSK', d.identified_on);
  const cols = FIELDS.filter((k) => vals[k] !== undefined);
  const row = (await c.query(`INSERT INTO risks(club_id,code,source,source_alert_id,created_by,${cols.join(',')}) VALUES ($1,$2,$3,$4,$5,${cols.map((_, i) => `$${i + 6}`).join(',')}) RETURNING *`,
    [cid(req), code, source.kind, source.alert_id ?? null, req.user.id, ...cols.map((k) => vals[k] ?? null)])).rows[0];
  await saveCategories(c, row.id, d.category_ids, d.primary_category_id);
  if (evaluated) await c.query(`INSERT INTO risk_assessments(risk_id,assessed_on,inherent_probability,inherent_impact,residual_probability,residual_impact,comment,assessed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [row.id, d.identified_on, d.inherent_probability, d.inherent_impact, d.residual_probability ?? null, d.residual_impact ?? null, d.assessment_comment ?? 'Évaluation initiale', req.user.id]);
  await audit(req, 'create', 'risks', row.id, null, { ...row, categories: d.category_ids }, source.kind === 'manuel' ? null : `Créé à partir ${source.kind === 'alerte' ? 'd’une alerte' : 'd’un incident'}`, c);
  return row;
}

risks.get('/risks', requirePerm('risk.read'), ah(async (req: any, res) => {
  const f = req.query as any; const where: string[] = []; const prm: any[] = [];
  const add = (sql: string, v: any) => { prm.push(v); where.push(sql.replace('?', `$${prm.length + 1}`)); };
  if (f.archived === '1') where.push('r.archived_at IS NOT NULL'); else if (f.archived !== 'all') where.push('r.archived_at IS NULL');
  if (f.status) add('r.status = ?', f.status);
  if (f.owner_user_id) add('r.owner_user_id = ?', Number(f.owner_user_id));
  if (f.from) add('r.identified_on >= ?', f.from);
  if (f.to) add('r.identified_on <= ?', f.to);
  if (f.strategic === '1') where.push('r.is_strategic');
  if (f.category_id) add('EXISTS (SELECT 1 FROM risk_category_links l WHERE l.risk_id=r.id AND l.category_id = ?)', Number(f.category_id));
  if (f.family) add('EXISTS (SELECT 1 FROM risk_category_links l JOIN risk_categories c ON c.id=l.category_id WHERE l.risk_id=r.id AND c.family = ANY(?::text[]))', String(f.family).split(','));
  let rows = await loadRisks(cid(req), await scopeOf(req), where.length ? ' AND ' + where.join(' AND ') : '', prm);
  if (f.level) rows = rows.filter((r) => (f.level === 'non_evalue' ? r.current_level == null : r.current_level === f.level));
  res.json(rows);
}));

risks.get('/risks/item/:id', requirePerm('risk.read'), ah(async (req: any, res) => {
  const base = await riskRow(req, req.params.id);
  const [r] = await loadRisks(cid(req), await scopeOf(req), ' AND r.id=$2', [base.id]);
  const assessments = await q(`SELECT a.*, u.full_name assessed_by_name FROM risk_assessments a LEFT JOIN users u ON u.id=a.assessed_by WHERE a.risk_id=$1 ORDER BY a.assessed_on DESC, a.id DESC`, [base.id]);
  const actions = await q(`SELECT a.*, u.full_name responsible_user_name FROM actions a LEFT JOIN users u ON u.id=a.responsible_user_id WHERE a.risk_id=$1 ORDER BY a.due_date`, [base.id]);
  const incidents = await q(`SELECT id, code, occurred_on, title, severity, resolution_status FROM risk_incidents WHERE risk_id=$1 ORDER BY occurred_on DESC`, [base.id]);
  const kris = await q(`SELECT id, code, name FROM kri_definitions WHERE risk_id=$1`, [base.id]);
  const alert = base.source_alert_id ? await one(`SELECT id, reason, origin, detected_at FROM alerts WHERE id=$1`, [base.source_alert_id]) : null;
  const actionIds = actions.map((a: any) => String(a.id));
  const history = await q(`SELECT id, at, user_label, action, entity, entity_id, before, after, reason FROM audit_log WHERE club_id=$1 AND ((entity='risks' AND entity_id=$2) OR (entity='actions' AND entity_id = ANY($3::text[]))) ORDER BY at DESC, id DESC LIMIT 300`,
    [cid(req), String(base.id), actionIds]);
  res.json({ ...r, assessments, actions, incidents, kris, source_alert: alert, history });
}));

risks.post('/risks', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(riskSchema, req.body); await ensureRiskSetup(cid(req));
  const row = await tx((c) => createRisk(req, d, c));
  res.status(201).json(row);
}));

risks.put('/risks/item/:id', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(riskSchema, req.body);
  const row = await tx(async (c) => {
    const before = await riskRow(req, req.params.id, c);
    if (before.archived_at) throw new HttpError(409, 'Risque archivé : désarchivez-le avant de le modifier.');
    await checkRefs(req, d, c);
    if (before.status === 'cloture' && d.status !== 'cloture' && !userCan(req, 'risk.validate')) throw new HttpError(403, 'Réouverture d’un risque clôturé réservée aux personnes habilitées à valider.');
    const beforeCats = (await c.query('SELECT category_id FROM risk_category_links WHERE risk_id=$1 ORDER BY category_id', [before.id])).rows.map((x: any) => x.category_id);
    const vals: any = { ...d, is_strategic: d.is_strategic ?? before.is_strategic, status: d.status ?? before.status };
    const cols = FIELDS.filter((k) => vals[k] !== undefined);
    const after = (await c.query(`UPDATE risks SET ${cols.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, [before.id, ...cols.map((k) => vals[k] ?? null)])).rows[0];
    await saveCategories(c, before.id, d.category_ids, d.primary_category_id);
    if (evalChanged(before, after)) await c.query(`INSERT INTO risk_assessments(risk_id,assessed_on,inherent_probability,inherent_impact,residual_probability,residual_impact,comment,assessed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [before.id, todayCasablanca(), after.inherent_probability, after.inherent_impact, after.residual_probability, after.residual_impact, d.assessment_comment ?? 'Modification de la fiche', req.user.id]);
    await audit(req, 'update', 'risks', before.id, { ...before, categories: beforeCats }, { ...after, categories: [...d.category_ids].sort((a, b) => a - b) }, null, c);
    return after;
  });
  res.json(row);
}));

// Évaluation (réévaluation périodique) : historisée, criticité recalculée
const assessSchema = z.object({ assessed_on: zDate, inherent_probability: level15, inherent_impact: level15, residual_probability: opt(level15), residual_impact: opt(level15), comment: zText(1000).min(3, 'Commentaire d’évaluation requis'), next_review_on: opt(zDate), status: z.enum(Object.keys(STATUSES) as [string, ...string[]]).optional() })
  .superRefine((v, ctx) => {
    if ((v.residual_probability == null) !== (v.residual_impact == null)) ctx.addIssue({ code: 'custom', path: ['residual_impact'], message: 'Renseignez à la fois la probabilité et l’impact du risque résiduel.' });
    const i = score(v.inherent_probability, v.inherent_impact)!, r = score(v.residual_probability, v.residual_impact);
    if (r != null && r > i) ctx.addIssue({ code: 'custom', path: ['residual_impact'], message: `Le risque résiduel (${r}) ne peut pas dépasser le risque inhérent (${i}).` });
  });
risks.post('/risks/item/:id/assess', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(assessSchema, req.body);
  if (d.status === 'cloture' && !userCan(req, 'risk.validate')) throw new HttpError(403, 'La clôture d’un risque est réservée aux personnes habilitées à valider.');
  const out = await tx(async (c) => {
    const before = await riskRow(req, req.params.id, c);
    if (before.archived_at) throw new HttpError(409, 'Risque archivé.');
    const st = (await c.query('SELECT * FROM risk_settings WHERE club_id=$1', [cid(req)])).rows[0];
    const next = d.next_review_on ?? addDays(d.assessed_on, st.review_months * 30);
    const status = d.status ?? (['identifie', 'en_evaluation'].includes(before.status) ? 'a_traiter' : before.status);
    const after = (await c.query(`UPDATE risks SET inherent_probability=$2, inherent_impact=$3, residual_probability=$4, residual_impact=$5, next_review_on=$6, status=$7, updated_at=now() WHERE id=$1 RETURNING *`,
      [before.id, d.inherent_probability, d.inherent_impact, d.residual_probability ?? null, d.residual_impact ?? null, next, status])).rows[0];
    const a = (await c.query(`INSERT INTO risk_assessments(risk_id,assessed_on,inherent_probability,inherent_impact,residual_probability,residual_impact,comment,assessed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [before.id, d.assessed_on, d.inherent_probability, d.inherent_impact, d.residual_probability ?? null, d.residual_impact ?? null, d.comment, req.user.id])).rows[0];
    await audit(req, 'update', 'risks', before.id, before, after, `Évaluation du ${d.assessed_on} : ${d.comment}`, c);
    return { risk: decorate(after, st), assessment: a };
  });
  res.json(out);
}));

risks.post('/risks/item/:id/archive', requirePerm('risk.validate'), ah(async (req: any, res) => {
  const reason = String(req.body?.reason ?? '').trim(); if (reason.length < 5) throw new HttpError(400, 'Motif d’archivage requis (5 caractères au moins).');
  const before = await riskRow(req, req.params.id); if (before.archived_at) throw new HttpError(409, 'Déjà archivé.');
  const after = await one(`UPDATE risks SET archived_at=now(), archived_by=$2, archive_reason=$3 WHERE id=$1 RETURNING *`, [before.id, req.user.id, reason]);
  await audit(req, 'archive', 'risks', before.id, { archived_at: null }, { archived_at: (after as any).archived_at }, reason); res.json(after);
}));
risks.post('/risks/item/:id/unarchive', requirePerm('risk.validate'), ah(async (req: any, res) => {
  const before = await riskRow(req, req.params.id); if (!before.archived_at) throw new HttpError(409, 'Ce risque n’est pas archivé.');
  const after = await one(`UPDATE risks SET archived_at=NULL, archived_by=NULL, archive_reason=NULL WHERE id=$1 RETURNING *`, [before.id]);
  await audit(req, 'unarchive', 'risks', before.id, { archived_at: before.archived_at, motif: before.archive_reason }, { archived_at: null }); res.json(after);
}));

// ------------------------------------------------------------ Plans de traitement (actions du plan d'action rattachées au risque)
const actionSchema = z.object({
  title: zText(300).min(3, 'Description trop courte'), objective: txt(1000), treatment_strategy: z.enum(['evitement', 'reduction', 'transfert', 'acceptation']),
  responsible: zText(150).min(2, 'Responsable requis'), responsible_user_id: opt(zId), budget_cents: opt(z.number().int().min(0)),
  start_date: opt(zDate), due_date: zDate, priority: z.enum(['haute', 'moyenne', 'basse']), status: z.enum(['planifiee', 'en_cours', 'realisee', 'abandonnee']),
  expected_result: txt(1000), actual_result: txt(1000), comment: txt(2000), completed_at: opt(zDate),
}).superRefine((v, ctx) => {
  if (v.start_date && v.due_date < v.start_date) ctx.addIssue({ code: 'custom', path: ['due_date'], message: 'La date limite précède la date de début.' });
  if (v.status === 'realisee' && !v.actual_result) ctx.addIssue({ code: 'custom', path: ['actual_result'], message: 'Indiquez le résultat obtenu pour une action réalisée.' });
});
const actionVals = (d: z.infer<typeof actionSchema>) => [d.title, d.objective ?? null, d.treatment_strategy, d.responsible, d.responsible_user_id ?? null, d.budget_cents ?? null, d.start_date ?? null, d.due_date,
  d.priority, d.status, d.expected_result ?? null, d.actual_result ?? null, d.comment ?? null, d.status === 'realisee' ? d.completed_at ?? todayCasablanca() : null];

risks.get('/risks/actions', requirePerm('risk.read'), ah(async (req: any, res) => {
  const f = req.query as any; const prm: any[] = [cid(req)]; let w = '';
  if (f.status === 'ouvertes') w += ` AND a.status IN ('planifiee','en_cours')`; else if (f.status) { prm.push(f.status); w += ` AND a.status=$${prm.length}`; }
  if (f.late === '1') w += ` AND a.status IN ('planifiee','en_cours') AND a.due_date < CURRENT_DATE`;
  if (f.strategy) { prm.push(f.strategy); w += ` AND a.treatment_strategy=$${prm.length}`; }
  if (f.risk_id) { prm.push(Number(f.risk_id)); w += ` AND a.risk_id=$${prm.length}`; }
  const rows = await q(`SELECT a.*, r.code risk_code, r.title risk_title, (a.status IN ('planifiee','en_cours') AND a.due_date < CURRENT_DATE) late
    FROM actions a JOIN risks r ON r.id=a.risk_id WHERE a.club_id=$1 AND r.archived_at IS NULL${w}${scopeSql('r', await scopeOf(req), prm)} ORDER BY a.due_date`, prm);
  res.json(rows);
}));
risks.post('/risks/item/:id/actions', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(actionSchema, req.body);
  const row = await tx(async (c) => {
    const r = await riskRow(req, req.params.id, c); if (r.archived_at) throw new HttpError(409, 'Risque archivé.');
    if (d.responsible_user_id && !(await c.query('SELECT 1 FROM users WHERE id=$1 AND club_id=$2', [d.responsible_user_id, cid(req)])).rows[0]) throw new HttpError(400, 'Responsable invalide.');
    const a = (await c.query(`INSERT INTO actions(club_id,risk_id,title,objective,treatment_strategy,responsible,responsible_user_id,budget_cents,start_date,due_date,priority,status,expected_result,actual_result,comment,completed_at,
        decision_date,strategic_objective,is_corrective,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
      [cid(req), r.id, ...actionVals(d), d.start_date ?? todayCasablanca(), `Traitement du risque ${r.code}`, d.treatment_strategy === 'reduction' || d.treatment_strategy === 'evitement', req.user.id])).rows[0];
    if (['identifie', 'en_evaluation', 'a_traiter'].includes(r.status) && d.status !== 'abandonnee') {
      await c.query(`UPDATE risks SET status='en_traitement', updated_at=now() WHERE id=$1`, [r.id]);
      await audit(req, 'update', 'risks', r.id, { status: r.status }, { status: 'en_traitement' }, `Action de traitement « ${d.title} » ajoutée`, c);
    }
    await audit(req, 'create', 'actions', a.id, null, a, `Plan de traitement du risque ${r.code}`, c);
    return a;
  });
  res.status(201).json(row);
}));
risks.put('/risks/actions/:aid', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(actionSchema, req.body);
  const row = await tx(async (c) => {
    const before = (await c.query('SELECT * FROM actions WHERE id=$1 AND club_id=$2 AND risk_id IS NOT NULL', [req.params.aid, cid(req)])).rows[0];
    if (!before) throw new HttpError(404, 'Action introuvable.');
    await riskRow(req, before.risk_id, c);
    const a = (await c.query(`UPDATE actions SET title=$2, objective=$3, treatment_strategy=$4, responsible=$5, responsible_user_id=$6, budget_cents=$7, start_date=$8, due_date=$9, priority=$10, status=$11,
        expected_result=$12, actual_result=$13, comment=$14, completed_at=$15 WHERE id=$1 RETURNING *`, [before.id, ...actionVals(d)])).rows[0];
    await audit(req, 'update', 'actions', before.id, before, a, null, c);
    return a;
  });
  res.json(row);
}));

// ------------------------------------------------------------ KRI
risks.get('/risks/kri', requirePerm('risk.read'), ah(async (req: any, res) => {
  await clubWide(req);
  res.json(await kriBoard(cid(req), String(req.query.period || todayCasablanca())));
}));
risks.post('/risks/kri/refresh', requirePerm('risk.write'), ah(async (req: any, res) => {
  await clubWide(req);
  const period = String(req.body?.period || todayCasablanca());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(period)) throw new HttpError(400, 'Période invalide.');
  const r = await refreshKris(cid(req), req.user.id, period);
  await audit(req, 'refresh', 'kri_values', null, null, r);
  res.json(r);
}));
const kriSchema = z.object({
  name: zText(200).min(3), family: z.enum(['financier', 'sportif', 'organisationnel', 'commercial']), definition: zText(1000).min(3), formula: zText(1000).min(3), data_source: zText(300).min(2),
  unit: z.enum(['%', 'MAD', 'nombre', 'jours']), frequency: z.enum(['mensuel', 'trimestriel', 'annuel']), direction: z.enum(['hausse_defavorable', 'baisse_defavorable']),
  threshold_normal: opt(z.number()), threshold_alert: opt(z.number()), threshold_critical: opt(z.number()),
  responsible_user_id: opt(zId), risk_id: opt(zId), active: z.boolean().optional(), code: opt(zText(20)),
}).superRefine((v, ctx) => {
  if (v.threshold_alert != null && v.threshold_critical != null) {
    const up = v.direction === 'hausse_defavorable';
    if (up ? v.threshold_critical < v.threshold_alert : v.threshold_critical > v.threshold_alert)
      ctx.addIssue({ code: 'custom', path: ['threshold_critical'], message: up ? 'Le seuil critique doit être supérieur ou égal au seuil d’alerte.' : 'Le seuil critique doit être inférieur ou égal au seuil d’alerte.' });
  }
});
risks.post('/risks/kri', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(kriSchema, req.body); await ensureRiskSetup(cid(req));
  const n = (await one<any>(`SELECT COUNT(*)::int n FROM kri_definitions WHERE club_id=$1 AND code LIKE 'PERSO-%'`, [cid(req)]))!.n + 1;
  const code = d.code?.trim() || `PERSO-${String(n).padStart(2, '0')}`;
  if (await one('SELECT 1 FROM kri_definitions WHERE club_id=$1 AND code=$2', [cid(req), code])) throw new HttpError(409, 'Ce code de KRI existe déjà.');
  const row = await one(`INSERT INTO kri_definitions(club_id,code,family,name,definition,formula,data_source,unit,frequency,direction,threshold_normal,threshold_alert,threshold_critical,responsible_user_id,risk_id,active,sort,updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,1000,$17) RETURNING *`,
    [cid(req), code, d.family, d.name, d.definition, d.formula, d.data_source, d.unit, d.frequency, d.direction, d.threshold_normal ?? null, d.threshold_alert ?? null, d.threshold_critical ?? null, d.responsible_user_id ?? null, d.risk_id ?? null, d.active ?? true, req.user.id]);
  await audit(req, 'create', 'kri_definitions', (row as any).id, null, row); res.status(201).json(row);
}));
risks.put('/risks/kri/:id', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(kriSchema, req.body);
  const before = await one<any>('SELECT * FROM kri_definitions WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!before) throw new HttpError(404, 'KRI introuvable.');
  if (d.risk_id && !(await one('SELECT 1 FROM risks WHERE id=$1 AND club_id=$2', [d.risk_id, cid(req)]))) throw new HttpError(400, 'Risque invalide.');
  // Indicateur calculé automatiquement : sa définition et sa formule restent celles du calcul
  const auto = !!before.auto_key;
  const after = await one<any>(`UPDATE kri_definitions SET name=$2, family=$3, definition=$4, formula=$5, data_source=$6, unit=$7, frequency=$8, direction=$9, threshold_normal=$10, threshold_alert=$11, threshold_critical=$12,
      responsible_user_id=$13, risk_id=$14, active=$15, updated_by=$16, updated_at=now() WHERE id=$1 RETURNING *`,
    [before.id, auto ? before.name : d.name, auto ? before.family : d.family, auto ? before.definition : d.definition, auto ? before.formula : d.formula, auto ? before.data_source : d.data_source,
      auto ? before.unit : d.unit, d.frequency, auto ? before.direction : d.direction, d.threshold_normal ?? null, d.threshold_alert ?? null, d.threshold_critical ?? null, d.responsible_user_id ?? null, d.risk_id ?? null, d.active ?? before.active, req.user.id]);
  await audit(req, 'update', 'kri_definitions', before.id, before, after);
  res.json(after);
}));
const kriValueSchema = z.object({ period: zDate, value: z.number(), note: txt(1000) });
risks.post('/risks/kri/:id/values', requirePerm('risk.write'), ah(async (req: any, res) => {
  await clubWide(req);
  const d = parse(kriValueSchema, req.body); const p = monthStart(d.period);
  const def = await one<any>('SELECT * FROM kri_definitions WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!def) throw new HttpError(404, 'KRI introuvable.');
  if (def.auto_key) throw new HttpError(409, 'Cet indicateur est calculé automatiquement à partir des données de l’application : il ne se saisit pas (pas de double saisie).');
  if (p > monthStart(todayCasablanca())) throw new HttpError(400, 'Impossible de saisir une mesure pour un mois futur.');
  const before = await one<any>('SELECT * FROM kri_values WHERE kri_id=$1 AND period=$2', [def.id, p]);
  const row = await one(`INSERT INTO kri_values(kri_id,period,value,origin,note,recorded_by) VALUES ($1,$2,$3,'manuel',$4,$5)
    ON CONFLICT (kri_id,period) DO UPDATE SET value=EXCLUDED.value, note=EXCLUDED.note, recorded_by=EXCLUDED.recorded_by, recorded_at=now() RETURNING *`, [def.id, p, d.value, d.note ?? null, req.user.id]);
  await audit(req, before ? 'update' : 'create', 'kri_values', (row as any).id, before ?? null, row, `Mesure ${def.code} ${p.slice(5, 7)}/${p.slice(0, 4)}`);
  const alerts = await signalKri(cid(req), req.user.id, def, p, d.value);
  res.json({ ...row, alerts });
}));

// ------------------------------------------------------------ Alertes à examiner (contrôle de gestion, KRI) → risque
risks.get('/risks/signals', requirePerm('risk.read'), ah(async (req: any, res) => {
  await clubWide(req);
  const all = req.query.status === 'all';
  const rows = await q(`SELECT a.*, ar.label rule_label, ar.type rule_type, k.code kri_code, k.name kri_name, k.family kri_family, r.code risk_code, r.title risk_title, u.full_name decided_by_name
    FROM alerts a LEFT JOIN alert_rules ar ON ar.id=a.rule_id LEFT JOIN kri_definitions k ON k.id=a.kri_id LEFT JOIN risks r ON r.id=a.risk_id LEFT JOIN users u ON u.id=a.risk_decided_by
    WHERE a.club_id=$1 ${all ? '' : `AND a.status IN ('ouverte','en_cours') AND a.risk_decision IS NULL`}
    ORDER BY (a.risk_decision IS NULL) DESC, CASE a.priority WHEN 'haute' THEN 0 WHEN 'moyenne' THEN 1 ELSE 2 END, a.detected_at DESC LIMIT 500`, [cid(req)]);
  res.json(rows);
}));
const RULE_CAT: Record<string, string> = { tresorerie_min: 'FIN', depassement_budget: 'FIN', creance_echue: 'FIN', dette_echue: 'FIN', ecart_prevision: 'FIN', contrat_echeance: 'JUR', rapport_retard: 'ADM', action_retard: 'ADM' };
const KRI_CAT: Record<string, string> = { financier: 'FIN', sportif: 'SPO', organisationnel: 'ADM', commercial: 'COM' };
async function signalRow(req: any, id: any) {
  const a = await one<any>(`SELECT a.*, ar.type rule_type, ar.label rule_label, k.family kri_family, k.code kri_code, k.name kri_name FROM alerts a LEFT JOIN alert_rules ar ON ar.id=a.rule_id LEFT JOIN kri_definitions k ON k.id=a.kri_id WHERE a.id=$1 AND a.club_id=$2`, [Number(id), cid(req)]);
  if (!a) throw new HttpError(404, 'Alerte introuvable.');
  return a;
}
/** Proposition de fiche préremplie à partir de l'alerte : rien n'est inventé (probabilité et impact restent à évaluer). */
risks.get('/risks/signals/:id/proposal', requirePerm('risk.validate'), ah(async (req: any, res) => {
  await clubWide(req); await ensureRiskSetup(cid(req));
  const a = await signalRow(req, req.params.id);
  const code = a.origin === 'kri' ? KRI_CAT[a.kri_family] : a.rule_type === 'kpi_seuil' ? ({ F: 'FIN', S: 'SPO', Y: 'SPO', G: 'ADM' } as any)[String(a.kpi_code ?? '').charAt(0)] : RULE_CAT[a.rule_type];
  const cat = code ? await one<any>('SELECT id FROM risk_categories WHERE club_id=$1 AND code=$2', [cid(req), code]) : null;
  res.json({
    title: a.origin === 'kri' ? `Dérive de l’indicateur ${a.kri_code} : ${a.kri_name}` : a.rule_label ? `${a.rule_label}` : 'Risque signalé par une alerte',
    description: a.reason, origin: 'interne', identified_on: todayCasablanca(), category_ids: cat ? [cat.id] : [], primary_category_id: cat?.id ?? null,
    owner_user_id: a.responsible_user_id ?? null, causes: null, consequences: null,
    note: 'Proposition générée automatiquement à partir de l’alerte : complétez et évaluez la probabilité et l’impact avant validation.',
  });
}));
risks.post('/risks/signals/:id/convert', requirePerm('risk.validate'), ah(async (req: any, res) => {
  await clubWide(req); const d = parse(riskSchema, req.body); await ensureRiskSetup(cid(req));
  const out = await tx(async (c) => {
    const a = (await c.query('SELECT * FROM alerts WHERE id=$1 AND club_id=$2 FOR UPDATE', [req.params.id, cid(req)])).rows[0];
    if (!a) throw new HttpError(404, 'Alerte introuvable.');
    if (a.risk_decision) throw new HttpError(409, 'Cette alerte a déjà fait l’objet d’une décision.');
    const r = await createRisk(req, d, c, { kind: 'alerte', alert_id: a.id });
    await c.query(`UPDATE alerts SET risk_id=$2, risk_decision='converti', risk_decided_by=$3, risk_decided_at=now(), status=CASE WHEN status='ouverte' THEN 'en_cours' ELSE status END WHERE id=$1`, [a.id, r.id, req.user.id]);
    await c.query('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [a.id, req.user.id, JSON.stringify({ evenement: 'transformee_en_risque', risque: r.code })]);
    await audit(req, 'update', 'alerts', a.id, { risk_decision: null }, { risk_decision: 'converti', risque: r.code }, 'Alerte validée et transformée en risque', c);
    return r;
  });
  res.status(201).json(out);
}));
risks.post('/risks/signals/:id/link', requirePerm('risk.validate'), ah(async (req: any, res) => {
  await clubWide(req);
  const d = parse(z.object({ risk_id: zId, reason: txt(500) }), req.body);
  const out = await tx(async (c) => {
    const a = (await c.query('SELECT * FROM alerts WHERE id=$1 AND club_id=$2 FOR UPDATE', [req.params.id, cid(req)])).rows[0];
    if (!a) throw new HttpError(404, 'Alerte introuvable.'); if (a.risk_decision) throw new HttpError(409, 'Cette alerte a déjà fait l’objet d’une décision.');
    const r = await riskRow(req, d.risk_id, c);
    await c.query(`UPDATE alerts SET risk_id=$2, risk_decision='rattache', risk_decision_reason=$4, risk_decided_by=$3, risk_decided_at=now(), status=CASE WHEN status='ouverte' THEN 'en_cours' ELSE status END WHERE id=$1`, [a.id, r.id, req.user.id, d.reason ?? null]);
    await c.query('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [a.id, req.user.id, JSON.stringify({ evenement: 'rattachee_au_risque', risque: r.code, motif: d.reason ?? null })]);
    await audit(req, 'update', 'alerts', a.id, { risk_decision: null }, { risk_decision: 'rattache', risque: r.code }, d.reason ?? 'Alerte rattachée à un risque existant', c);
    return { ok: true, risk_id: r.id };
  });
  res.json(out);
}));
risks.post('/risks/signals/:id/reject', requirePerm('risk.validate'), ah(async (req: any, res) => {
  await clubWide(req);
  const reason = String(req.body?.reason ?? '').trim(); if (reason.length < 5) throw new HttpError(400, 'Motif du rejet requis (5 caractères au moins).');
  const out = await tx(async (c) => {
    const a = (await c.query('SELECT * FROM alerts WHERE id=$1 AND club_id=$2 FOR UPDATE', [req.params.id, cid(req)])).rows[0];
    if (!a) throw new HttpError(404, 'Alerte introuvable.'); if (a.risk_decision) throw new HttpError(409, 'Cette alerte a déjà fait l’objet d’une décision.');
    await c.query(`UPDATE alerts SET risk_decision='rejete', risk_decision_reason=$2, risk_decided_by=$3, risk_decided_at=now(), status='ignoree', resolved_at=now() WHERE id=$1`, [a.id, reason, req.user.id]);
    await c.query('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [a.id, req.user.id, JSON.stringify({ evenement: 'rejetee', motif: reason })]);
    await audit(req, 'update', 'alerts', a.id, { status: a.status, risk_decision: null }, { status: 'ignoree', risk_decision: 'rejete' }, reason, c);
    return { ok: true };
  });
  res.json(out);
}));

// ------------------------------------------------------------ Incidents et crises
const incidentSchema = z.object({
  occurred_on: zDate, title: zText(200).min(3), description: zText(5000).min(5, 'Description trop courte'), category_id: opt(zId), department_id: opt(zId), people_involved: txt(1000),
  severity: z.enum(['mineure', 'moderee', 'grave', 'critique']), consequences: txt(), immediate_measures: txt(), responsible_user_id: opt(zId), responsible_name: txt(150),
  resolution_status: z.enum(['ouvert', 'en_cours', 'resolu', 'clos']), resolved_on: opt(zDate), lessons_learned: txt(), risk_id: opt(zId),
  is_crisis: z.boolean().optional(), crisis_status: opt(z.enum(['active', 'retour_normale'])), crisis_closed_on: opt(zDate),
}).superRefine((v, ctx) => {
  if (v.occurred_on > todayCasablanca()) ctx.addIssue({ code: 'custom', path: ['occurred_on'], message: 'Un incident ne peut pas être daté dans le futur.' });
  if (['resolu', 'clos'].includes(v.resolution_status) && !v.resolved_on) ctx.addIssue({ code: 'custom', path: ['resolved_on'], message: 'Indiquez la date de résolution.' });
  if (v.resolution_status === 'clos' && !v.lessons_learned) ctx.addIssue({ code: 'custom', path: ['lessons_learned'], message: 'Le retour d’expérience est requis pour clore un incident.' });
});
const INC_FIELDS = ['occurred_on', 'title', 'description', 'category_id', 'department_id', 'people_involved', 'severity', 'consequences', 'immediate_measures', 'responsible_user_id', 'responsible_name',
  'resolution_status', 'resolved_on', 'lessons_learned', 'risk_id', 'is_crisis', 'crisis_status', 'crisis_closed_on'] as const;
async function incidentRow(req: any, id: any, c?: any) {
  if (!/^\d+$/.test(String(id))) throw new HttpError(404, 'Incident introuvable.');
  const prm: any[] = [Number(id), cid(req)]; const scope = await scopeOf(req, c ?? undefined);
  const sql = `SELECT * FROM risk_incidents i WHERE i.id=$1 AND i.club_id=$2${scopeSql('i', scope, prm)}`;
  const r = c ? (await c.query(sql, prm)).rows[0] : await one<any>(sql, prm);
  if (!r) throw new HttpError(404, 'Incident introuvable.');
  return r;
}
async function checkIncident(req: any, d: z.infer<typeof incidentSchema>, c: any) {
  const scope = await scopeOf(req, c);
  if (scope && (!d.department_id || !scope.deps.includes(d.department_id))) throw new HttpError(403, 'Rattachez l’incident à l’un de vos départements.');
  if (d.category_id && !(await c.query('SELECT 1 FROM risk_categories WHERE id=$1 AND club_id=$2', [d.category_id, cid(req)])).rows[0]) throw new HttpError(400, 'Domaine invalide.');
  if (d.risk_id) await riskRow(req, d.risk_id, c);
  if (!d.responsible_user_id && !d.responsible_name) throw new HttpError(400, 'Désignez le responsable du traitement.');
}
const incVals = (d: any) => { const v: any = { ...d, is_crisis: d.is_crisis ?? false }; if (v.is_crisis && !v.crisis_status) v.crisis_status = 'active'; if (!v.is_crisis) { v.crisis_status = null; v.crisis_closed_on = null; } return v; };

risks.get('/risks/incidents', requirePerm('risk.read'), ah(async (req: any, res) => {
  const f = req.query as any; const prm: any[] = [cid(req)]; let w = '';
  if (f.from) { prm.push(f.from); w += ` AND i.occurred_on >= $${prm.length}`; }
  if (f.to) { prm.push(f.to); w += ` AND i.occurred_on <= $${prm.length}`; }
  if (f.crisis === '1') w += ' AND i.is_crisis';
  const rows = await q(`SELECT i.*, c.name category_name, c.family category_family, r.code risk_code, r.title risk_title, COALESCE(u.full_name, i.responsible_name) responsible,
      (SELECT COUNT(*)::int FROM risk_incident_files f WHERE f.incident_id=i.id) files
    FROM risk_incidents i LEFT JOIN risk_categories c ON c.id=i.category_id LEFT JOIN risks r ON r.id=i.risk_id LEFT JOIN users u ON u.id=i.responsible_user_id
    WHERE i.club_id=$1${w}${scopeSql('i', await scopeOf(req), prm)} ORDER BY i.occurred_on DESC, i.id DESC`, prm);
  res.json(rows);
}));
risks.get('/risks/incidents/:id', requirePerm('risk.read'), ah(async (req: any, res) => {
  const i = await incidentRow(req, req.params.id);
  const files = await q(`SELECT a.id, a.filename, a.mime, a.size, f.added_at FROM risk_incident_files f JOIN attachments a ON a.id=f.attachment_id WHERE f.incident_id=$1 ORDER BY f.added_at`, [i.id]);
  const log = await q(`SELECT l.*, u.full_name user_name FROM risk_crisis_log l LEFT JOIN users u ON u.id=l.user_id WHERE l.incident_id=$1 ORDER BY l.at`, [i.id]);
  const history = await q(`SELECT at, user_label, action, before, after, reason FROM audit_log WHERE club_id=$1 AND entity='risk_incidents' AND entity_id=$2 ORDER BY at DESC LIMIT 200`, [cid(req), String(i.id)]);
  res.json({ ...i, files, log, history });
}));
risks.post('/risks/incidents', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(incidentSchema, req.body); await ensureRiskSetup(cid(req));
  const row = await tx(async (c) => {
    await checkIncident(req, d, c); const v = incVals(d);
    const code = await nextCode(c, 'risk_incidents', cid(req), 'INC', d.occurred_on);
    const cols = INC_FIELDS.filter((k) => v[k] !== undefined);
    const r = (await c.query(`INSERT INTO risk_incidents(club_id,code,created_by,${cols.join(',')}) VALUES ($1,$2,$3,${cols.map((_, i) => `$${i + 4}`).join(',')}) RETURNING *`, [cid(req), code, req.user.id, ...cols.map((k) => v[k] ?? null)])).rows[0];
    await audit(req, 'create', 'risk_incidents', r.id, null, r, null, c);
    return r;
  });
  res.status(201).json(row);
}));
risks.put('/risks/incidents/:id', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(incidentSchema, req.body);
  const row = await tx(async (c) => {
    const before = await incidentRow(req, req.params.id, c); await checkIncident(req, d, c); const v = incVals(d);
    const cols = INC_FIELDS.filter((k) => v[k] !== undefined);
    const r = (await c.query(`UPDATE risk_incidents SET ${cols.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, [before.id, ...cols.map((k) => v[k] ?? null)])).rows[0];
    await audit(req, 'update', 'risk_incidents', before.id, before, r, null, c);
    return r;
  });
  res.json(row);
}));
risks.post('/risks/incidents/:id/files', requirePerm('risk.write'), upload.single('file'), ah(async (req: any, res) => {
  const i = await incidentRow(req, req.params.id);
  const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  if (!/^(application\/pdf|image\/(jpeg|png)|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet))$/.test(f.mimetype)) throw new HttpError(400, 'Formats acceptés : PDF, JPEG, PNG, Word, Excel.');
  const att = await tx(async (c) => {
    const a = await storeAttachment(c, cid(req), req.user.id, f.buffer, f.originalname || 'piece', f.mimetype);
    await c.query('INSERT INTO risk_incident_files(incident_id,attachment_id,added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [i.id, a.id, req.user.id]);
    await audit(req, 'update', 'risk_incidents', i.id, null, { piece_ajoutee: a.filename }, 'Pièce justificative', c);
    return a;
  });
  res.status(201).json({ ok: true, attachment_id: att.id });
}));
risks.get('/risks/incidents/:id/files/:att', requirePerm('risk.read'), ah(async (req: any, res) => {
  const i = await incidentRow(req, req.params.id);
  const a = await one<any>(`SELECT a.* FROM risk_incident_files f JOIN attachments a ON a.id=f.attachment_id WHERE f.incident_id=$1 AND a.id=$2`, [i.id, Number(req.params.att)]);
  if (!a) throw new HttpError(404, 'Pièce introuvable.');
  res.setHeader('Content-Type', a.mime); res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(a.filename)}"`); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(await readAttachment(a.storage_name));
}));
risks.post('/risks/incidents/:id/log', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(z.object({ kind: z.enum(['decision', 'mesure', 'communication', 'retour_normale', 'autre']), text: zText(3000).min(3) }), req.body);
  const out = await tx(async (c) => {
    const i = await incidentRow(req, req.params.id, c);
    if (!i.is_crisis) throw new HttpError(409, 'Le journal de crise n’est ouvert que pour un incident déclaré en crise.');
    const l = (await c.query('INSERT INTO risk_crisis_log(incident_id,kind,text,user_id) VALUES ($1,$2,$3,$4) RETURNING *', [i.id, d.kind, d.text, req.user.id])).rows[0];
    if (d.kind === 'retour_normale' && i.crisis_status !== 'retour_normale') await c.query(`UPDATE risk_incidents SET crisis_status='retour_normale', crisis_closed_on=$2, updated_at=now() WHERE id=$1`, [i.id, todayCasablanca()]);
    await audit(req, 'update', 'risk_incidents', i.id, null, { journal_de_crise: d.kind, texte: d.text }, null, c);
    return l;
  });
  res.status(201).json(out);
}));
risks.post('/risks/incidents/:id/create-risk', requirePerm('risk.write'), ah(async (req: any, res) => {
  const d = parse(riskSchema, req.body);
  const out = await tx(async (c) => {
    const i = await incidentRow(req, req.params.id, c);
    if (i.risk_id) throw new HttpError(409, 'Cet incident est déjà relié à un risque.');
    const r = await createRisk(req, d, c, { kind: 'incident' });
    await c.query('UPDATE risk_incidents SET risk_id=$2, updated_at=now() WHERE id=$1', [i.id, r.id]);
    await audit(req, 'update', 'risk_incidents', i.id, { risk_id: null }, { risk_id: r.id, risque: r.code }, 'Nouveau risque créé à partir de l’incident', c);
    return r;
  });
  res.status(201).json(out);
}));

// ------------------------------------------------------------ Tableau de bord, notifications, export
risks.get('/risks/dashboard', requirePerm('risk.read'), ah(async (req: any, res) => {
  res.json(await riskDashboard(cid(req), await scopeOf(req), { category_id: req.query.category_id ? Number(req.query.category_id) : null }));
}));
risks.get('/risks/notifications', requirePerm('risk.read'), ah(async (req: any, res) => {
  res.json(await riskNotifications(cid(req), await scopeOf(req)));
}));

// Historique des modifications du module (utilisateur, date et heure, ancienne et nouvelle valeur)
risks.get('/risks/history', requirePerm('risk.read'), ah(async (req: any, res) => {
  const scope = await scopeOf(req); const f = req.query as any; const prm: any[] = [cid(req)]; let w = '';
  if (f.from) { prm.push(f.from); w += ` AND l.at::date >= $${prm.length}`; }
  if (f.to) { prm.push(f.to); w += ` AND l.at::date <= $${prm.length}`; }
  let rows = await q<any>(`SELECT l.id, l.at, l.user_label, l.action, l.entity, l.entity_id, l.before, l.after, l.reason FROM audit_log l
    WHERE l.club_id=$1 AND (l.entity IN ('risks','risk_incidents','kri_definitions','kri_values','risk_settings','risk_categories')
      OR (l.entity='actions' AND EXISTS (SELECT 1 FROM actions a WHERE a.id::text=l.entity_id AND a.risk_id IS NOT NULL))
      OR (l.entity='alerts' AND (l.after ? 'risk_decision'))
      OR (l.entity='deleted_records' AND l.after->>'entity' IN ('risks','risk_incidents')))${w}
    ORDER BY l.at DESC, l.id DESC LIMIT 1000`, prm);
  if (scope) {
    const own = new Set((await loadRisks(cid(req), scope, '')).map((r) => String(r.id)));
    const incs = new Set((await q<any>(`SELECT id FROM risk_incidents i WHERE i.club_id=$1${scopeSql('i', scope, [cid(req)].concat([]))}`, [cid(req), scope.deps])).map((x) => String(x.id)));
    rows = rows.filter((r) => (r.entity === 'risks' && own.has(r.entity_id)) || (r.entity === 'risk_incidents' && incs.has(r.entity_id)) || (r.entity === 'actions' && own.has(String(r.after?.risk_id ?? r.before?.risk_id))));
  }
  res.json(rows);
}));

risks.get('/risks/export.xlsx', requirePerm('risk.read'), ah(async (req: any, res) => {
  const scope = await scopeOf(req); const st = await riskSettings(cid(req));
  const fr = (d: any) => (d ? String(d instanceof Date ? d.toISOString() : d).slice(0, 10).split('-').reverse().join('/') : '');
  const all = await loadRisks(cid(req), scope, '');
  const wb = new ExcelJS.Workbook(); wb.creator = 'Contrôle de gestion du club';
  const sheet = (name: string, cols: [string, string, number][]) => { const ws = wb.addWorksheet(name); ws.columns = cols.map(([header, key, width]) => ({ header, key, width })); ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }]; return ws; };
  const reg = sheet('Registre', [['Identifiant', 'code', 13], ['Intitulé', 'title', 40], ['Catégories', 'cats', 30], ['Sous-catégorie', 'sub', 18], ['Origine', 'origin', 10], ['Description', 'desc', 50], ['Causes', 'causes', 40],
    ['Conséquences', 'cons', 40], ['Objectif stratégique', 'obj', 30], ['Stratégique', 'strat', 10], ['Identifié le', 'ident', 12], ['Responsable', 'owner', 22], ['Département', 'dep', 18],
    ['Probabilité inhérente', 'ip', 10], ['Impact inhérent', 'ii', 10], ['Criticité inhérente', 'is', 10], ['Niveau inhérent', 'il', 10], ['Mesures existantes', 'ctrl', 40], ['Mesures proposées', 'prop', 40],
    ['Probabilité résiduelle', 'rp', 10], ['Impact résiduel', 'ri', 10], ['Criticité résiduelle', 'rs', 10], ['Niveau résiduel', 'rl', 10], ['Stratégie', 'trt', 12], ['Prochaine évaluation', 'next', 12],
    ['Statut', 'status', 18], ['Actions ouvertes', 'ao', 8], ['Actions en retard', 'al', 8], ['Archivé', 'arch', 10]]);
  for (const r of all) reg.addRow({ code: r.code, title: r.title, cats: r.categories.map((c: any) => c.name).join(' ; '), sub: r.subcategory, origin: r.origin, desc: r.description, causes: r.causes, cons: r.consequences,
    obj: r.strategic_objective, strat: r.is_strategic ? 'Oui' : '', ident: fr(r.identified_on), owner: r.owner, dep: r.department_name, ip: r.inherent_probability, ii: r.inherent_impact, is: r.inherent_score, il: LEVELS[r.inherent_level] ?? 'Non évalué',
    ctrl: r.existing_controls, prop: r.proposed_measures, rp: r.residual_probability, ri: r.residual_impact, rs: r.residual_score, rl: LEVELS[r.residual_level] ?? '', trt: STRATEGIES[r.treatment_strategy] ?? '', next: fr(r.next_review_on),
    status: STATUSES[r.status], ao: r.actions_open, al: r.actions_late, arch: r.archived_at ? fr(r.archived_at) : '' });
  const ids = all.map((r) => r.id);
  const ev = sheet('Évaluations', [['Risque', 'code', 13], ['Date', 'date', 12], ['P. inhérente', 'ip', 10], ['I. inhérent', 'ii', 10], ['Criticité inhérente', 'is', 10], ['P. résiduelle', 'rp', 10], ['I. résiduel', 'ri', 10], ['Criticité résiduelle', 'rs', 10], ['Commentaire', 'c', 50], ['Évaluateur', 'u', 20]]);
  if (ids.length) for (const a of await q<any>(`SELECT a.*, r.code, u.full_name FROM risk_assessments a JOIN risks r ON r.id=a.risk_id LEFT JOIN users u ON u.id=a.assessed_by WHERE a.risk_id = ANY($1::int[]) ORDER BY r.code, a.assessed_on`, [ids]))
    ev.addRow({ code: a.code, date: fr(a.assessed_on), ip: a.inherent_probability, ii: a.inherent_impact, is: score(a.inherent_probability, a.inherent_impact), rp: a.residual_probability, ri: a.residual_impact, rs: score(a.residual_probability, a.residual_impact), c: a.comment, u: a.full_name });
  const ac = sheet('Plans de traitement', [['Risque', 'code', 13], ['Action', 'title', 40], ['Stratégie', 'strat', 12], ['Objectif', 'obj', 30], ['Responsable', 'resp', 20], ['Budget (MAD)', 'bud', 12], ['Début', 'start', 12], ['Date limite', 'due', 12],
    ['Priorité', 'prio', 10], ['Statut', 'status', 12], ['En retard', 'late', 9], ['Résultat attendu', 'exp', 30], ['Résultat obtenu', 'act', 30], ['Commentaire', 'com', 30]]);
  const ACT: any = { planifiee: 'Planifiée', en_cours: 'En cours', realisee: 'Réalisée', abandonnee: 'Abandonnée' };
  if (ids.length) for (const a of await q<any>(`SELECT a.*, r.code FROM actions a JOIN risks r ON r.id=a.risk_id WHERE a.risk_id = ANY($1::int[]) ORDER BY r.code, a.due_date`, [ids]))
    ac.addRow({ code: a.code, title: a.title, strat: STRATEGIES[a.treatment_strategy] ?? '', obj: a.objective, resp: a.responsible, bud: a.budget_cents == null ? null : Number(a.budget_cents) / 100, start: fr(a.start_date), due: fr(a.due_date),
      prio: a.priority, status: ACT[a.status], late: ['planifiee', 'en_cours'].includes(a.status) && fr(a.due_date) && String(a.due_date).slice(0, 10) < todayCasablanca() ? 'Oui' : '', exp: a.expected_result, act: a.actual_result, com: a.comment });
  if (!scope) {
    const kr = sheet('KRI', [['Code', 'code', 9], ['Indicateur', 'name', 40], ['Famille', 'fam', 14], ['Formule', 'formula', 50], ['Source', 'src', 30], ['Unité', 'unit', 8], ['Seuil normal', 'n', 10], ['Seuil d’alerte', 'a', 10], ['Seuil critique', 'c', 10],
      ['Mois', 'period', 10], ['Valeur', 'value', 12], ['Statut', 'status', 16], ['Origine', 'origin', 18], ['Responsable', 'resp', 20]]);
    for (const k of await kriBoard(cid(req), todayCasablanca()))
      kr.addRow({ code: k.code, name: k.name, fam: k.family, formula: k.formula, src: k.data_source, unit: k.unit, n: k.threshold_normal == null ? null : Number(k.threshold_normal), a: k.threshold_alert == null ? null : Number(k.threshold_alert), c: k.threshold_critical == null ? null : Number(k.threshold_critical),
        period: k.period.slice(0, 7), value: k.value ?? 'Données manquantes', status: KRI_STATUS[k.status], origin: k.recorded ? 'Enregistrée' : k.live ? 'Calcul automatique' : k.auto_key ? 'Calcul automatique' : 'Saisie', resp: k.responsible_name });
    const kh = sheet('Historique KRI', [['Code', 'code', 9], ['Indicateur', 'name', 40], ['Mois', 'period', 10], ['Valeur', 'value', 12], ['Origine', 'origin', 10], ['Note', 'note', 40]]);
    for (const v of await q<any>(`SELECT v.*, k.code, k.name FROM kri_values v JOIN kri_definitions k ON k.id=v.kri_id WHERE k.club_id=$1 ORDER BY k.code, v.period`, [cid(req)]))
      kh.addRow({ code: v.code, name: v.name, period: String(v.period).slice(0, 7), value: Number(v.value), origin: v.origin === 'auto' ? 'Automatique' : 'Saisie', note: v.note });
  }
  const inc = sheet('Incidents', [['Identifiant', 'code', 13], ['Date', 'date', 12], ['Intitulé', 'title', 36], ['Domaine', 'dom', 26], ['Gravité', 'sev', 10], ['Description', 'desc', 50], ['Personnes / services', 'people', 26], ['Conséquences', 'cons', 36],
    ['Mesures immédiates', 'meas', 36], ['Responsable', 'resp', 20], ['État', 'state', 12], ['Résolu le', 'res', 12], ['Retour d’expérience', 'rex', 40], ['Risque relié', 'risk', 13], ['Crise', 'crisis', 14]]);
  const STATE: any = { ouvert: 'Ouvert', en_cours: 'En cours', resolu: 'Résolu', clos: 'Clos' };
  const prm: any[] = [cid(req)];
  for (const i of await q<any>(`SELECT i.*, c.name dom, r.code rcode, COALESCE(u.full_name, i.responsible_name) resp FROM risk_incidents i LEFT JOIN risk_categories c ON c.id=i.category_id LEFT JOIN risks r ON r.id=i.risk_id LEFT JOIN users u ON u.id=i.responsible_user_id
    WHERE i.club_id=$1${scopeSql('i', scope, prm)} ORDER BY i.occurred_on`, prm))
    inc.addRow({ code: i.code, date: fr(i.occurred_on), title: i.title, dom: i.dom, sev: SEVERITIES[i.severity], desc: i.description, people: i.people_involved, cons: i.consequences, meas: i.immediate_measures, resp: i.resp,
      state: STATE[i.resolution_status], res: fr(i.resolved_on), rex: i.lessons_learned, risk: i.rcode, crisis: i.is_crisis ? (i.crisis_status === 'retour_normale' ? 'Retour à la normale' : 'Crise active') : '' });
  const info = wb.addWorksheet('Lisez-moi');
  info.addRows([['Export du management des risques'], [`Édité le ${fr(todayCasablanca())} par ${req.user.full_name}`], [`Criticité = probabilité × impact (1 à 25). Faible : 1 à ${st.low_max} ; modéré : ${st.low_max + 1} à ${st.moderate_max} ; élevé : ${st.moderate_max + 1} à 25.`],
    ['Données issues exclusivement des enregistrements de l’application ; « Données manquantes » signale une valeur non calculable.'], ...(scope ? [['Export limité aux risques et incidents de vos départements.']] : [])]);
  info.getRow(1).font = { bold: true, size: 13 }; info.getColumn(1).width = 110;
  await audit(req, 'export', 'risks', null, null, { format: 'xlsx', risques: all.length });
  const buf = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="management-des-risques-${todayCasablanca()}.xlsx"`);
  res.end(Buffer.from(buf as ArrayBuffer));
}));
