// École de loisirs footballistique : familles, enfants, inscriptions, documents, échéancier, paiements et reçus,
// impayés et rappels, équipements, entraînements, tableau de bord. Règles financières : voir lib/school.ts.
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import PDFDocument from 'pdfkit';
import { q, one, tx } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError, userCan, assertPeriodOpen } from '../lib/http.js';
import { zDate, zId, opt, zText } from '../lib/crud.js';
import { storeAttachment, readAttachment } from '../lib/storage.js';
import { pdfFonts } from '../lib/fonts.js';
import { clubBrand, drawLogo } from '../lib/pdf.js';
import { todayCasablanca, round2 } from '../lib/kpi-core.js';
import { scopeOf } from '../lib/scope.js';
import { executeDeletion } from '../lib/deletion.js';
import { applyMove, openStore, type Ctx } from '../lib/store.js';
import { adoptSchoolItems } from '../lib/store-spaces.js';
import { createIssues, returnIssue } from '../lib/store-equipment.js';
import {
  chargeForIssue, setupSchool, settingsOf, plannedCharges, createCharge, syncRevenue, billDue, chargeBalanceSql, nextReceiptNo, autoAllocate,
  DOC_TYPES, DOC_LABELS, DEFAULT_REMINDER, addMonths, monthOf,
} from '../lib/school.js';

export const school = Router();
const cid = (req: any) => req.user!.club_id as number;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const zCentsPos = z.number().int().min(0);
const can = (req: any, p: any) => userCan(req, p);

// Un utilisateur limité à des départements n'accède à l'école que si le département « École de loisirs » en fait partie
school.use('/school', ah(async (req: any, _res, next) => {
  const s = await scopeOf(req);
  if (s) {
    const st = await one<any>('SELECT department_id FROM school_settings WHERE club_id=$1', [cid(req)]);
    if (!st?.department_id || !s.deps.includes(st.department_id)) throw new HttpError(403, 'Accès limité à votre département : l’école de loisirs n’en fait pas partie.');
  }
  next();
}));

// ------------------------------------------------------------ Paramètres
school.get('/school/settings', requirePerm('school.read'), ah(async (req, res) => {
  const st = await one<any>(`SELECT s.*, d.name department_name, a.name account_name FROM school_settings s LEFT JOIN departments d ON d.id=s.department_id LEFT JOIN bank_accounts a ON a.id=s.account_id WHERE s.club_id=$1`, [cid(req)]);
  const fees = await q('SELECT f.*, c.name category_name FROM school_fee_types f JOIN categories c ON c.id=f.category_id WHERE f.club_id=$1 ORDER BY f.sort, f.id', [cid(req)]);
  const categories = await q(`SELECT y.id, y.name FROM youth_categories y WHERE y.club_id=$1 AND y.department_id=$2 ORDER BY y.name`, [cid(req), st?.department_id ?? -1]);
  const accounts = can(req, 'school.finance') ? await q(`SELECT id, name, type FROM bank_accounts WHERE club_id=$1 AND active ORDER BY type DESC, name`, [cid(req)]) : [];
  res.json({ initialized: !!st, settings: st ?? null, fees, categories, accounts, doc_types: DOC_TYPES.map((d) => ({ value: d, label: DOC_LABELS[d] })), default_reminder: DEFAULT_REMINDER });
}));
school.post('/school/setup', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(z.object({ start_date: zDate }), req.body);
  const created = await tx(async (c) => {
    const x = await setupSchool(c, cid(req), req.user.id, { start_date: d.start_date });
    await audit(req, 'create', 'school_settings', cid(req), null, { elements_crees: x }, 'Initialisation de l’école de loisirs', c);
    return x;
  });
  res.json({ ok: true, created });
}));
const settingsSchema = z.object({
  activity_name: zText(120).min(3), birth_year_min: z.number().int().min(2000).max(2030), birth_year_max: z.number().int().min(2000).max(2030),
  start_date: opt(zDate), schedule: z.array(z.object({ jour: z.number().int().min(1).max(7), debut: z.string().regex(/^\d{2}:\d{2}$/), fin: z.string().regex(/^\d{2}:\d{2}$/) })).max(14),
  monthly_due_day: z.number().int().min(1).max(28), season_months: z.array(z.number().int().min(1).max(12)).max(12),
  account_id: opt(zId), payment_methods: z.array(zText(40).min(2)).min(1).max(10), receipt_prefix: z.string().regex(/^[A-Z0-9-]{2,15}$/, 'Préfixe : lettres majuscules, chiffres et tirets'), reminder_text: opt(zText(2000)),
}).partial();
school.put('/school/settings', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(settingsSchema, req.body);
  const before = await one<any>('SELECT * FROM school_settings WHERE club_id=$1', [cid(req)]); if (!before) throw new HttpError(409, 'Initialisez d’abord l’école.');
  if (d.account_id && !(await one('SELECT 1 FROM bank_accounts WHERE id=$1 AND club_id=$2', [d.account_id, cid(req)]))) throw new HttpError(400, 'Compte invalide.');
  const keys = Object.keys(d); if (!keys.length) return res.json(before);
  const vals = keys.map((k) => (k === 'schedule' ? JSON.stringify((d as any)[k]) : (d as any)[k]));
  const row = await one(`UPDATE school_settings SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')}, updated_by=$${keys.length + 2}, updated_at=now() WHERE club_id=$1 RETURNING *`, [cid(req), ...vals, req.user.id]);
  await audit(req, 'update', 'school_settings', cid(req), before, row);
  res.json(row);
}));
const feeSchema = z.object({ label: zText(80).min(2), amount_cents: zCentsPos, periodicity: z.enum(['unique', 'saison', 'trimestre', 'mois']), mandatory: z.boolean(), active: z.boolean(), pass_through: z.boolean() }).partial();
school.put('/school/fee-types/:id', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(feeSchema, req.body);
  const before = await one('SELECT * FROM school_fee_types WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!before) throw new HttpError(404, 'Frais introuvable.');
  const keys = Object.keys(d); if (!keys.length) return res.json(before);
  const row = await one(`UPDATE school_fee_types SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [before.id, ...keys.map((k) => (d as any)[k])]);
  await audit(req, 'update', 'school_fee_types', before.id, before, row, 'Les échéances déjà créées gardent leur montant ; le nouveau tarif s’applique aux suivantes.');
  res.json(row);
}));
school.post('/school/fee-types', requirePerm('settings.manage'), ah(async (req: any, res) => {
  const d = parse(z.object({ code: z.string().regex(/^[a-z0-9_]{2,30}$/), label: zText(80).min(2), amount_cents: zCentsPos, periodicity: z.enum(['unique', 'saison', 'trimestre', 'mois']), mandatory: z.boolean().optional(), category_id: zId }), req.body);
  if (!(await one(`SELECT 1 FROM categories WHERE id=$1 AND club_id=$2 AND kind='recette'`, [d.category_id, cid(req)]))) throw new HttpError(400, 'Catégorie de recette invalide.');
  const row = await one(`INSERT INTO school_fee_types(club_id,code,label,amount_cents,periodicity,category_id,mandatory,sort) VALUES ($1,$2,$3,$4,$5,$6,$7,50) RETURNING *`, [cid(req), d.code, d.label, d.amount_cents, d.periodicity, d.category_id, d.mandatory ?? false]);
  await audit(req, 'create', 'school_fee_types', row.id, null, row); res.status(201).json(row);
}));

// ------------------------------------------------------------ Familles
const famSchema = z.object({
  name: zText(120).min(2), guardian1_name: zText(120).min(2), guardian1_role: z.enum(['père', 'mère', 'représentant légal']), guardian1_phone: opt(zText(30)), guardian1_email: opt(z.string().email().or(z.literal(''))),
  guardian2_name: opt(zText(120)), guardian2_role: opt(z.enum(['père', 'mère', 'représentant légal'])), guardian2_phone: opt(zText(30)), guardian2_email: opt(z.string().email().or(z.literal(''))),
  address: opt(zText(300)), id_document: opt(z.enum(['CNIE', 'passeport', 'autre'])), consent_data_at: opt(zDate), consent_image: z.boolean().optional(), notes: opt(zText(1000)),
});
const balanceCols = (req: any) => (can(req, 'school.finance.read') ? `,
    (SELECT COALESCE(SUM(ch.amount_cents - ch.discount_cents),0) FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id WHERE k.family_id=f.id AND ch.status='facturee')::bigint facture_cents,
    (SELECT COALESCE(SUM(a.amount_cents),0) FROM school_payment_allocations a JOIN school_payments p ON p.id=a.payment_id WHERE p.family_id=f.id AND p.cancelled_at IS NULL)::bigint encaisse_cents` : '');
school.get('/school/families', requirePerm('school.families'), ah(async (req, res) => {
  res.json(await q(`SELECT f.*, (SELECT COUNT(*)::int FROM school_children k WHERE k.family_id=f.id) enfants${balanceCols(req)} FROM school_families f WHERE f.club_id=$1 ORDER BY f.name`, [cid(req)]));
}));
async function ownFamily(req: any, id: any) { const f = await one<any>('SELECT * FROM school_families WHERE id=$1 AND club_id=$2', [id, cid(req)]); if (!f) throw new HttpError(404, 'Famille introuvable.'); return f; }
school.post('/school/families', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(famSchema, req.body); const keys = Object.keys(d);
  const row = await one(`INSERT INTO school_families(club_id,created_by,${keys.join(',')}) VALUES ($1,$2,${keys.map((_, i) => `$${i + 3}`).join(',')}) RETURNING *`, [cid(req), req.user.id, ...keys.map((k) => (d as any)[k] === '' ? null : (d as any)[k])]);
  await audit(req, 'create', 'school_families', row.id, null, row); res.status(201).json(row);
}));
school.put('/school/families/:id', requirePerm('school.write'), ah(async (req: any, res) => {
  const before = await ownFamily(req, req.params.id); const d = parse(famSchema.partial(), req.body); const keys = Object.keys(d);
  if (!keys.length) return res.json(before);
  const row = await one(`UPDATE school_families SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [before.id, ...keys.map((k) => (d as any)[k] === '' ? null : (d as any)[k])]);
  await audit(req, 'update', 'school_families', before.id, before, row); res.json(row);
}));
school.get('/school/families/:id', requirePerm('school.families'), ah(async (req, res) => {
  const f = await ownFamily(req, req.params.id);
  const children = await q<any>(`SELECT k.*, e.id enrollment_id, e.status, e.season_id, s.label season_label, y.name category_name FROM school_children k
    LEFT JOIN LATERAL (SELECT * FROM school_enrollments x WHERE x.child_id=k.id ORDER BY x.enrolled_on DESC LIMIT 1) e ON TRUE LEFT JOIN seasons s ON s.id=e.season_id LEFT JOIN youth_categories y ON y.id=e.youth_category_id
    WHERE k.family_id=$1 ORDER BY k.birth_date`, [f.id]);
  const out: any = { ...f, children };
  if (can(req, 'school.finance.read')) {
    out.charges = await chargesOf(req, 'k.family_id=$2', [cid(req), f.id]);
    out.payments = await q(`SELECT p.*, u.full_name created_by_name FROM school_payments p LEFT JOIN users u ON u.id=p.created_by WHERE p.family_id=$1 ORDER BY p.paid_on DESC, p.id DESC`, [f.id]);
    out.reminders = await q('SELECT * FROM school_reminders WHERE family_id=$1 ORDER BY created_at DESC', [f.id]);
  }
  res.json(out);
}));
// Droit d'accès (loi 09-08) : export de toutes les données d'une famille
school.get('/school/families/:id/export', requirePerm('school.families'), ah(async (req: any, res) => {
  const f = await ownFamily(req, req.params.id);
  const children = await q<any>('SELECT * FROM school_children WHERE family_id=$1', [f.id]);
  const enr = await q<any>('SELECT * FROM school_enrollments WHERE child_id = ANY($1::int[])', [children.map((x) => x.id)]);
  const docs = await q<any>(`SELECT id, enrollment_id, doc_type, status, received_on, expires_on${can(req, 'medical.read') ? ', medical_note' : ''} FROM school_documents WHERE enrollment_id = ANY($1::int[])`, [enr.map((x) => x.id)]);
  const fin = can(req, 'school.finance.read') ? { echeances: await chargesOf(req, 'k.family_id=$2', [cid(req), f.id]), paiements: await q('SELECT * FROM school_payments WHERE family_id=$1', [f.id]) } : {};
  await audit(req, 'export', 'school_families', f.id, null, { motif: 'Export des données de la famille (loi 09-08)' });
  res.setHeader('Content-Disposition', `attachment; filename="famille-${f.id}.json"`);
  res.json({ exporte_le: new Date().toISOString(), famille: f, enfants: children, inscriptions: enr, documents: docs, ...fin });
}));

// ------------------------------------------------------------ Enfants et inscriptions
async function categoryFor(c: any, clubId: number, depId: number | null, birthYear: number) {
  return (await c.query(`SELECT id FROM youth_categories WHERE club_id=$1 AND department_id IS NOT DISTINCT FROM $2 AND name LIKE $3 LIMIT 1`, [clubId, depId, `%${birthYear}%`])).rows[0]?.id ?? null;
}
const DOC_REQ = DOC_TYPES.length;
school.get('/school/children', requirePerm('school.read'), ah(async (req: any, res) => {
  const p: any[] = [cid(req)]; let w = 'k.club_id=$1';
  if (req.query.season_id) { p.push(Number(req.query.season_id)); w += ` AND e.season_id=$${p.length}`; }
  if (req.query.category_id) { p.push(Number(req.query.category_id)); w += ` AND e.youth_category_id=$${p.length}`; }
  if (req.query.status) { p.push(String(req.query.status)); w += ` AND e.status=$${p.length}`; }
  const fam = can(req, 'school.families'), fin = can(req, 'school.finance.read');
  const rows = await q<any>(`SELECT k.id, k.code, k.last_name, k.first_name, ${fam ? 'k.birth_date,' : ''} EXTRACT(YEAR FROM k.birth_date)::int birth_year, k.player_id,
      e.id enrollment_id, e.season_id, e.status, e.enrolled_on, e.youth_category_id, y.name category_name,
      ${fam ? `f.id family_id, f.name family_name, f.guardian1_name, f.guardian1_phone, e.insurance_status, e.insurance_until, e.license_status, e.license_until,
      (SELECT COUNT(*)::int FROM school_documents d WHERE d.enrollment_id=e.id AND d.status='recu' AND (d.expires_on IS NULL OR d.expires_on >= CURRENT_DATE)) docs_ok,` : ''}
      ${fin ? `(SELECT COALESCE(SUM(ch.amount_cents - ch.discount_cents - ${chargeBalanceSql}),0) FROM school_charges ch WHERE ch.enrollment_id=e.id AND ch.status='facturee')::bigint reste_du_cents,` : ''}
      (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE a.present) / NULLIF(COUNT(*),0), 1) FROM attendances a WHERE a.player_id=k.player_id) presence_pct
    FROM school_children k JOIN school_families f ON f.id=k.family_id
    LEFT JOIN LATERAL (SELECT * FROM school_enrollments x WHERE x.child_id=k.id ${req.query.season_id ? 'AND x.season_id=$2' : ''} ORDER BY x.enrolled_on DESC LIMIT 1) e ON TRUE
    LEFT JOIN youth_categories y ON y.id=e.youth_category_id WHERE ${w} ORDER BY k.last_name, k.first_name`, p);
  res.json(rows.map((r) => (fam ? { ...r, docs_required: DOC_REQ, dossier_complet: r.docs_ok >= DOC_REQ } : r)));
}));

const childSchema = z.object({
  family_id: opt(zId), family: famSchema.optional(),
  last_name: zText(80).min(1), first_name: zText(80).min(1), birth_date: zDate,
  season_id: zId, enrolled_on: zDate, youth_category_id: opt(zId), with_tenue: z.boolean().optional(), notes: opt(zText(1000)),
  allow_duplicate: z.boolean().optional(),
});
school.post('/school/children', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(childSchema, req.body); const clubId = cid(req);
  if (!d.family_id && !d.family) throw new HttpError(400, 'Choisissez une famille existante ou renseignez le représentant légal.');
  const result = await tx(async (c) => {
    const st = await settingsOf(c, clubId);
    const by = Number(d.birth_date.slice(0, 4));
    if (by < st.birth_year_min || by > st.birth_year_max) throw new HttpError(400, `L’école accueille les enfants nés entre ${st.birth_year_min} et ${st.birth_year_max} (année de naissance : ${by}).`);
    const season = (await c.query('SELECT * FROM seasons WHERE id=$1 AND club_id=$2', [d.season_id, clubId])).rows[0]; if (!season) throw new HttpError(400, 'Saison invalide.');
    if (!d.allow_duplicate) {
      const dup = (await c.query(`SELECT code FROM school_children WHERE club_id=$1 AND lower(last_name)=lower($2) AND lower(first_name)=lower($3) AND birth_date=$4`, [clubId, d.last_name.trim(), d.first_name.trim(), d.birth_date])).rows[0];
      if (dup) throw new HttpError(409, `Cet enfant est déjà enregistré (${dup.code}). Réinscrivez-le plutôt depuis sa fiche.`, { code: 'doublon', child_code: dup.code });
    }
    let familyId = d.family_id ?? null;
    if (familyId) { if (!(await c.query('SELECT 1 FROM school_families WHERE id=$1 AND club_id=$2', [familyId, clubId])).rows.length) throw new HttpError(400, 'Famille invalide.'); }
    else {
      const f = d.family!; const keys = Object.keys(f);
      familyId = (await c.query(`INSERT INTO school_families(club_id,created_by,${keys.join(',')}) VALUES ($1,$2,${keys.map((_, i) => `$${i + 3}`).join(',')}) RETURNING id`, [clubId, req.user.id, ...keys.map((k) => (f as any)[k] === '' ? null : (f as any)[k])])).rows[0].id;
    }
    const cat = d.youth_category_id ?? (await categoryFor(c, clubId, st.department_id, by));
    const seq = (await c.query(`SELECT COUNT(*)::int n FROM school_children WHERE club_id=$1 AND code LIKE $2`, [clubId, `ENF-${d.enrolled_on.slice(0, 4)}-%`])).rows[0].n + 1;
    const code = `ENF-${d.enrolled_on.slice(0, 4)}-${String(seq).padStart(4, '0')}`;
    const player = (await c.query(`INSERT INTO players(club_id,full_name,birth_year,youth_category_id,from_academy,joined_on,active) VALUES ($1,$2,$3,$4,FALSE,$5,TRUE) RETURNING id`, [clubId, `${d.last_name.trim()} ${d.first_name.trim()}`, by, cat, d.enrolled_on])).rows[0];
    const child = (await c.query(`INSERT INTO school_children(club_id,code,family_id,last_name,first_name,birth_date,player_id,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [clubId, code, familyId, d.last_name.trim(), d.first_name.trim(), d.birth_date, player.id, d.notes ?? null, req.user.id])).rows[0];
    const enr = await enroll(c, req, child, season, d.enrolled_on, cat, d.with_tenue);
    await audit(req, 'create', 'school_children', child.id, null, { code, enfant: `${child.last_name} ${child.first_name}`, famille: familyId, saison: season.label, echeances: enr.charges }, 'Inscription à l’école de loisirs', c);
    return { child, enrollment_id: enr.id, charges: enr.charges };
  });
  res.status(201).json(result);
}));
async function enroll(c: any, req: any, child: any, season: any, enrolledOn: string, cat: number | null, withTenue?: boolean) {
  const clubId = cid(req); const st = await settingsOf(c, clubId);
  if (enrolledOn > season.end_date || enrolledOn < season.start_date) throw new HttpError(400, `La date d’inscription doit être comprise dans la saison ${season.label}.`);
  const e = (await c.query(`INSERT INTO school_enrollments(club_id,child_id,season_id,youth_category_id,enrolled_on,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [clubId, child.id, season.id, cat, enrolledOn, req.user.id])).rows[0];
  for (const t of DOC_TYPES) await c.query('INSERT INTO school_documents(enrollment_id,doc_type) VALUES ($1,$2)', [e.id, t]);
  const fees = (await c.query('SELECT * FROM school_fee_types WHERE club_id=$1 ORDER BY sort', [clubId])).rows;
  const plan = plannedCharges(enrolledOn, season.end_date, st, fees, withTenue ? ['tenue'] : []);
  let n = 0;
  for (const p of plan) if (await createCharge(c, clubId, req.user.id, { ...e, child_name: `${child.last_name} ${child.first_name}` }, p)) n++;
  await billDue(c, clubId);
  return { id: e.id, charges: n };
}
school.post('/school/enrollments', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(z.object({ child_id: zId, season_id: zId, enrolled_on: zDate, youth_category_id: opt(zId), with_tenue: z.boolean().optional() }), req.body);
  const r = await tx(async (c) => {
    const child = (await c.query('SELECT * FROM school_children WHERE id=$1 AND club_id=$2', [d.child_id, cid(req)])).rows[0]; if (!child) throw new HttpError(404, 'Enfant introuvable.');
    const season = (await c.query('SELECT * FROM seasons WHERE id=$1 AND club_id=$2', [d.season_id, cid(req)])).rows[0]; if (!season) throw new HttpError(400, 'Saison invalide.');
    if ((await c.query('SELECT 1 FROM school_enrollments WHERE child_id=$1 AND season_id=$2', [child.id, season.id])).rows.length) throw new HttpError(409, 'Cet enfant est déjà inscrit pour cette saison.');
    const st = await settingsOf(c, cid(req));
    const cat = d.youth_category_id ?? (await categoryFor(c, cid(req), st.department_id, Number(String(child.birth_date).slice(0, 4))));
    if (child.player_id) await c.query('UPDATE players SET youth_category_id=$2, active=TRUE, left_on=NULL WHERE id=$1', [child.player_id, cat]);
    const e = await enroll(c, req, child, season, d.enrolled_on, cat, d.with_tenue);
    await audit(req, 'create', 'school_enrollments', e.id, null, { enfant: child.code, saison: season.label, echeances: e.charges }, 'Réinscription', c);
    return e;
  });
  res.status(201).json(r);
}));
school.get('/school/children/:id', requirePerm('school.read'), ah(async (req: any, res) => {
  const k = await one<any>('SELECT * FROM school_children WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!k) throw new HttpError(404, 'Enfant introuvable.');
  const fam = can(req, 'school.families'), med = can(req, 'medical.read');
  const enrollments = await q<any>(`SELECT e.*, s.label season_label, y.name category_name FROM school_enrollments e JOIN seasons s ON s.id=e.season_id LEFT JOIN youth_categories y ON y.id=e.youth_category_id WHERE e.child_id=$1 ORDER BY e.enrolled_on DESC`, [k.id]);
  const out: any = { id: k.id, code: k.code, last_name: k.last_name, first_name: k.first_name, birth_year: Number(String(k.birth_date).slice(0, 4)), player_id: k.player_id, enrollments: enrollments.map((e) => (fam ? e : { id: e.id, season_label: e.season_label, category_name: e.category_name, status: e.status })) };
  if (fam) {
    Object.assign(out, { birth_date: k.birth_date, notes: k.notes, family: await one('SELECT * FROM school_families WHERE id=$1', [k.family_id]) });
    out.documents = await q(`SELECT d.id, d.enrollment_id, d.doc_type, d.status, d.received_on, d.expires_on, d.attachment_id IS NOT NULL has_file${med ? ', d.medical_note' : ''} FROM school_documents d JOIN school_enrollments e ON e.id=d.enrollment_id WHERE e.child_id=$1 ORDER BY e.enrolled_on DESC, d.id`, [k.id]);
    out.equipment = await q(`SELECT m.*, i.designation, i.size, i.reference FROM school_stock_moves m JOIN school_items i ON i.id=m.item_id JOIN school_enrollments e ON e.id=m.enrollment_id WHERE e.child_id=$1 ORDER BY m.move_date DESC`, [k.id]);
  }
  if (can(req, 'school.finance.read')) out.charges = await chargesOf(req, 'e.child_id=$2', [cid(req), k.id]);
  out.attendance = await one(`SELECT COUNT(*)::int seances, COUNT(*) FILTER (WHERE a.present)::int presences FROM attendances a WHERE a.player_id=$1`, [k.player_id ?? -1]);
  out.evaluations = await q('SELECT * FROM evaluations WHERE player_id=$1 ORDER BY eval_date DESC', [k.player_id ?? -1]);
  res.json(out);
}));
school.put('/school/children/:id', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(z.object({ last_name: zText(80).min(1), first_name: zText(80).min(1), birth_date: zDate, family_id: zId, notes: opt(zText(1000)) }).partial(), req.body);
  const before = await one<any>('SELECT * FROM school_children WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!before) throw new HttpError(404, 'Enfant introuvable.');
  if (d.family_id) await ownFamily(req, d.family_id);
  const keys = Object.keys(d); if (!keys.length) return res.json(before);
  const row = await tx(async (c) => {
    const r = (await c.query(`UPDATE school_children SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [before.id, ...keys.map((k) => (d as any)[k])])).rows[0];
    if (r.player_id) await c.query('UPDATE players SET full_name=$2, birth_year=$3 WHERE id=$1', [r.player_id, `${r.last_name} ${r.first_name}`, Number(String(r.birth_date).slice(0, 4))]);
    await audit(req, 'update', 'school_children', r.id, before, r, null, c);
    return r;
  });
  res.json(row);
}));
school.put('/school/enrollments/:id', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(z.object({
    status: z.enum(['dossier_en_cours', 'complet', 'actif', 'suspendu', 'termine']), youth_category_id: opt(zId),
    insurance_status: z.enum(['a_souscrire', 'en_cours', 'valide', 'expiree']), insurance_until: opt(zDate), license_status: z.enum(['a_demander', 'demandee', 'valide', 'expiree']),
    license_number: opt(zText(40)), license_until: opt(zDate), left_on: opt(zDate), notes: opt(zText(1000)), cancel_future: z.boolean(), reason: opt(zText(300)),
  }).partial(), req.body);
  const before = await one<any>('SELECT * FROM school_enrollments WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!before) throw new HttpError(404, 'Inscription introuvable.');
  const { cancel_future, reason, ...upd } = d; const keys = Object.keys(upd);
  const out = await tx(async (c) => {
    const r = keys.length ? (await c.query(`UPDATE school_enrollments SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [before.id, ...keys.map((k) => (upd as any)[k])])).rows[0] : before;
    const child = (await c.query('SELECT player_id FROM school_children WHERE id=$1', [r.child_id])).rows[0];
    if (upd.youth_category_id !== undefined && child?.player_id) await c.query('UPDATE players SET youth_category_id=$2 WHERE id=$1', [child.player_id, upd.youth_category_id]);
    if ((upd.status === 'suspendu' || upd.status === 'termine') && child?.player_id) await c.query('UPDATE players SET active=FALSE, left_on=COALESCE($2, left_on) WHERE id=$1', [child.player_id, upd.left_on ?? null]);
    if (upd.status === 'actif' && child?.player_id) await c.query('UPDATE players SET active=TRUE, left_on=NULL WHERE id=$1', [child.player_id]);
    let cancelled = 0;
    if (cancel_future) {
      // échéances futures non encore facturées et sans paiement : annulées (jamais les montants déjà facturés)
      const fut = (await c.query(`SELECT ch.id FROM school_charges ch WHERE ch.enrollment_id=$1 AND ch.status='prevue' AND ch.due_date > $2 AND NOT EXISTS (SELECT 1 FROM school_payment_allocations a WHERE a.charge_id=ch.id)`, [r.id, upd.left_on ?? todayCasablanca()])).rows;
      for (const f of fut) { await c.query(`UPDATE school_charges SET status='annulee', cancel_reason=$2 WHERE id=$1`, [f.id, reason ?? `Inscription ${upd.status ?? 'modifiée'}`]); await syncRevenue(c, f.id); cancelled++; }
    }
    await audit(req, 'update', 'school_enrollments', r.id, before, { ...r, echeances_annulees: cancelled }, reason ?? null, c);
    return { ...r, cancelled_charges: cancelled };
  });
  res.json(out);
}));

// Documents du dossier (le certificat médical et ses annotations sont réservés aux personnes habilitées)
async function ownDoc(req: any, id: any) {
  const d = await one<any>('SELECT d.*, e.club_id FROM school_documents d JOIN school_enrollments e ON e.id=d.enrollment_id WHERE d.id=$1 AND e.club_id=$2', [id, cid(req)]);
  if (!d) throw new HttpError(404, 'Document introuvable.'); return d;
}
school.put('/school/documents/:id', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(z.object({ status: z.enum(['manquant', 'recu', 'refuse']), received_on: opt(zDate), expires_on: opt(zDate), medical_note: opt(zText(1000)) }).partial(), req.body);
  const before = await ownDoc(req, req.params.id);
  if (d.medical_note !== undefined && !can(req, 'medical.read')) throw new HttpError(403, 'Données de santé : saisie réservée aux personnes habilitées.');
  const keys = Object.keys(d); if (!keys.length) return res.json(before);
  if (d.status === 'recu' && !d.received_on && !before.received_on) { (d as any).received_on = todayCasablanca(); keys.push('received_on'); }
  const row = await one<any>(`UPDATE school_documents SET ${[...new Set(keys)].map((k, i) => `${k}=$${i + 2}`).join(',')}, updated_by=$${new Set(keys).size + 2}, updated_at=now() WHERE id=$1 RETURNING id, enrollment_id, doc_type, status, received_on, expires_on`,
    [before.id, ...[...new Set(keys)].map((k) => (d as any)[k]), req.user.id]);
  // dossier complet : passage automatique de « dossier en cours » à « complet »
  const ok = await one<any>(`SELECT COUNT(*)::int n FROM school_documents WHERE enrollment_id=$1 AND status='recu' AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)`, [before.enrollment_id]);
  if (ok.n >= DOC_REQ) await q(`UPDATE school_enrollments SET status='complet' WHERE id=$1 AND status='dossier_en_cours'`, [before.enrollment_id]);
  await audit(req, 'update', 'school_documents', before.id, { doc_type: before.doc_type, status: before.status }, { status: row.status, medical_note: d.medical_note ? '(confidentiel)' : undefined });
  res.json(row);
}));
school.post('/school/documents/:id/file', requirePerm('school.write'), upload.single('file'), ah(async (req: any, res) => {
  const doc = await ownDoc(req, req.params.id);
  if (doc.doc_type === 'certificat_medical' && !can(req, 'medical.read')) throw new HttpError(403, 'Certificat médical : dépôt réservé aux personnes habilitées.');
  const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  if (!/^(application\/pdf|image\/(jpeg|png))$/.test(f.mimetype)) throw new HttpError(400, 'Formats acceptés : PDF, JPEG, PNG.');
  const r = await tx(async (c) => {
    const att = await storeAttachment(c, cid(req), req.user.id, f.buffer, f.originalname || 'document', f.mimetype);
    await c.query(`UPDATE school_documents SET attachment_id=$2, status='recu', received_on=COALESCE(received_on, $3), updated_by=$4, updated_at=now() WHERE id=$1`, [doc.id, att.id, todayCasablanca(), req.user.id]);
    await audit(req, 'update', 'school_documents', doc.id, null, { fichier: att.filename }, 'Pièce déposée', c);
    return att;
  });
  res.json({ ok: true, attachment_id: r.id });
}));
school.get('/school/documents/:id/file', requirePerm('school.families'), ah(async (req: any, res) => {
  const doc = await ownDoc(req, req.params.id);
  if (doc.doc_type === 'certificat_medical' && !can(req, 'medical.read')) throw new HttpError(403, 'Certificat médical : consultation réservée aux personnes habilitées.');
  const a = await one<any>('SELECT * FROM attachments WHERE id=$1 AND club_id=$2', [doc.attachment_id, cid(req)]); if (!a) throw new HttpError(404, 'Aucun fichier.');
  await audit(req, 'export', 'school_documents', doc.id, null, { consultation: a.filename });
  res.setHeader('Content-Type', a.mime); res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(a.filename)}"`); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(await readAttachment(a.storage_name));
}));

// Alertes : dossiers incomplets, pièces et couvertures expirées ou bientôt expirées (30 jours)
school.get('/school/alerts', requirePerm('school.families'), ah(async (req: any, res) => {
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10); const today = todayCasablanca();
  const base = `FROM school_enrollments e JOIN school_children k ON k.id=e.child_id WHERE e.club_id=$1 AND e.status NOT IN ('termine')`;
  const incomplete = await q(`SELECT k.id child_id, k.code, k.last_name, k.first_name, e.id enrollment_id,
      ARRAY(SELECT d.doc_type FROM school_documents d WHERE d.enrollment_id=e.id AND (d.status<>'recu' OR (d.expires_on IS NOT NULL AND d.expires_on < $2))) manquants ${base}
      AND EXISTS (SELECT 1 FROM school_documents d WHERE d.enrollment_id=e.id AND (d.status<>'recu' OR (d.expires_on IS NOT NULL AND d.expires_on < $2))) ORDER BY k.last_name`, [cid(req), today]);
  const expiring = await q(`SELECT k.id child_id, k.code, k.last_name, k.first_name, x.what, x.until FROM school_enrollments e JOIN school_children k ON k.id=e.child_id
      CROSS JOIN LATERAL (VALUES ('assurance', e.insurance_until), ('licence', e.license_until)) x(what, until)
      WHERE e.club_id=$1 AND e.status NOT IN ('termine') AND x.until IS NOT NULL AND x.until <= $2
    UNION ALL SELECT k.id, k.code, k.last_name, k.first_name, d.doc_type, d.expires_on FROM school_documents d JOIN school_enrollments e ON e.id=d.enrollment_id JOIN school_children k ON k.id=e.child_id
      WHERE e.club_id=$1 AND e.status NOT IN ('termine') AND d.status='recu' AND d.expires_on IS NOT NULL AND d.expires_on <= $2 ORDER BY 6`, [cid(req), soon]);
  res.json({ incomplete, expiring, doc_labels: DOC_LABELS });
}));

// ------------------------------------------------------------ Échéancier et paiements
async function chargesOf(req: any, where: string, params: any[]) {
  return q(`SELECT ch.*, f.code fee_code, f.label fee_label, k.id child_id, k.code child_code, k.last_name, k.first_name, k.family_id,
      ch.amount_cents - ch.discount_cents net_cents, ${chargeBalanceSql}::bigint paid_cents,
      ch.amount_cents - ch.discount_cents - ${chargeBalanceSql}::bigint rest_cents, r.reference revenue_reference, u.full_name discount_by_name
    FROM school_charges ch JOIN school_fee_types f ON f.id=ch.fee_type_id JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id
    LEFT JOIN revenues r ON r.id=ch.revenue_id LEFT JOIN users u ON u.id=ch.discount_by
    WHERE ch.club_id=$1 AND ${where} ORDER BY ch.due_date, ch.id`, params);
}
school.get('/school/charges', requirePerm('school.finance.read'), ah(async (req: any, res) => {
  await tx((c) => billDue(c, cid(req)));
  const p: any[] = [cid(req)]; let w = 'TRUE';
  if (req.query.family_id) { p.push(Number(req.query.family_id)); w += ` AND k.family_id=$${p.length}`; }
  if (req.query.from) { p.push(req.query.from); w += ` AND ch.due_date >= $${p.length}`; }
  if (req.query.to) { p.push(req.query.to); w += ` AND ch.due_date <= $${p.length}`; }
  if (req.query.fee_code) { p.push(req.query.fee_code); w += ` AND f.code = $${p.length}`; }
  if (req.query.status) { p.push(req.query.status); w += ` AND ch.status = $${p.length}`; }
  res.json(await chargesOf(req, w, p));
}));
school.post('/school/charges', requirePerm('school.finance'), ah(async (req: any, res) => {
  const d = parse(z.object({ enrollment_id: zId, fee_type_id: zId, label: opt(zText(120)), due_date: zDate, amount_cents: opt(zCentsPos) }), req.body);
  const r = await tx(async (c) => {
    const e = (await c.query(`SELECT e.*, k.last_name || ' ' || k.first_name child_name FROM school_enrollments e JOIN school_children k ON k.id=e.child_id WHERE e.id=$1 AND e.club_id=$2`, [d.enrollment_id, cid(req)])).rows[0]; if (!e) throw new HttpError(404, 'Inscription introuvable.');
    const fee = (await c.query('SELECT * FROM school_fee_types WHERE id=$1 AND club_id=$2', [d.fee_type_id, cid(req)])).rows[0]; if (!fee) throw new HttpError(400, 'Frais invalide.');
    const ch = await createCharge(c, cid(req), req.user.id, e, { fee, label: d.label ?? fee.label, period_start: d.due_date, period_end: null, due_date: d.due_date, amount_cents: d.amount_cents ?? undefined });
    if (!ch) throw new HttpError(409, 'Cette échéance existe déjà (même frais, même date).');
    await billDue(c, cid(req));
    await audit(req, 'create', 'school_charges', ch.id, null, ch, null, c);
    return ch;
  });
  res.status(201).json(r);
}));
// Remise exceptionnelle : motif obligatoire et validation par un responsable habilité
school.put('/school/charges/:id/discount', requirePerm('school.validate'), ah(async (req: any, res) => {
  const d = parse(z.object({ discount_cents: zCentsPos, reason: zText(300).min(5, 'Motif obligatoire (5 caractères minimum)') }), req.body);
  const r = await tx(async (c) => {
    const ch = (await c.query(`SELECT ch.*, ${chargeBalanceSql}::bigint paid FROM school_charges ch WHERE ch.id=$1 AND ch.club_id=$2`, [req.params.id, cid(req)])).rows[0]; if (!ch) throw new HttpError(404, 'Échéance introuvable.');
    if (ch.status === 'annulee') throw new HttpError(409, 'Échéance annulée.');
    if (d.discount_cents > Number(ch.amount_cents)) throw new HttpError(400, 'La remise dépasse le montant.');
    if (Number(ch.amount_cents) - d.discount_cents < Number(ch.paid)) throw new HttpError(409, 'Le montant après remise serait inférieur à ce qui a déjà été payé.');
    await c.query('UPDATE school_charges SET discount_cents=$2, discount_reason=$3, discount_by=$4 WHERE id=$1', [ch.id, d.discount_cents, d.reason, req.user.id]);
    await syncRevenue(c, ch.id);
    await audit(req, 'update', 'school_charges', ch.id, { remise: ch.discount_cents }, { remise: d.discount_cents }, d.reason, c);
    return { ok: true };
  });
  res.json(r);
}));
school.post('/school/charges/:id/cancel', requirePerm('school.finance'), ah(async (req: any, res) => {
  const d = parse(z.object({ reason: zText(300).min(5, 'Motif obligatoire (5 caractères minimum)') }), req.body);
  await tx(async (c) => {
    const ch = (await c.query(`SELECT ch.*, ${chargeBalanceSql}::bigint paid FROM school_charges ch WHERE ch.id=$1 AND ch.club_id=$2`, [req.params.id, cid(req)])).rows[0]; if (!ch) throw new HttpError(404, 'Échéance introuvable.');
    if (Number(ch.paid) > 0) throw new HttpError(409, 'Des paiements sont affectés à cette échéance : annulez d’abord le reçu concerné.');
    if (ch.status === 'annulee') return;
    await c.query(`UPDATE school_charges SET status='annulee', cancel_reason=$2 WHERE id=$1`, [ch.id, d.reason]);
    await syncRevenue(c, ch.id);
    await audit(req, 'cancel', 'school_charges', ch.id, { status: ch.status }, { status: 'annulee' }, d.reason, c);
  });
  res.json({ ok: true });
}));

school.get('/school/payments', requirePerm('school.finance.read'), ah(async (req: any, res) => {
  const p: any[] = [cid(req)]; let w = 'p.club_id=$1';
  if (req.query.from) { p.push(req.query.from); w += ` AND p.paid_on >= $${p.length}`; }
  if (req.query.to) { p.push(req.query.to); w += ` AND p.paid_on <= $${p.length}`; }
  if (req.query.family_id) { p.push(Number(req.query.family_id)); w += ` AND p.family_id=$${p.length}`; }
  res.json(await q(`SELECT p.*, f.name family_name, a.name account_name, u.full_name created_by_name FROM school_payments p JOIN school_families f ON f.id=p.family_id
    JOIN bank_accounts a ON a.id=p.account_id LEFT JOIN users u ON u.id=p.created_by WHERE ${w} ORDER BY p.paid_on DESC, p.id DESC`, p));
}));
school.post('/school/payments', requirePerm('school.finance'), ah(async (req: any, res) => {
  const d = parse(z.object({ family_id: zId, paid_on: zDate, amount_cents: z.number().int().positive(), method: zText(40).min(2), account_id: opt(zId), reference: opt(zText(80)), payer_name: opt(zText(120)), notes: opt(zText(500)),
    allocations: z.array(z.object({ charge_id: zId, amount_cents: z.number().int().positive() })).max(60).optional() }), req.body);
  const clubId = cid(req);
  await assertPeriodOpen(clubId, d.paid_on);
  const r = await tx(async (c) => {
    const st = await settingsOf(c, clubId);
    if (!st.payment_methods.includes(d.method)) throw new HttpError(400, `Mode de paiement non configuré (${st.payment_methods.join(', ')}).`);
    const accountId = d.account_id ?? st.account_id; if (!accountId) throw new HttpError(400, 'Choisissez le compte (caisse ou banque) qui reçoit le paiement.');
    if (!(await c.query('SELECT 1 FROM bank_accounts WHERE id=$1 AND club_id=$2', [accountId, clubId])).rows.length) throw new HttpError(400, 'Compte invalide.');
    const fam = (await c.query('SELECT * FROM school_families WHERE id=$1 AND club_id=$2', [d.family_id, clubId])).rows[0]; if (!fam) throw new HttpError(404, 'Famille introuvable.');
    const allocs = d.allocations?.length ? d.allocations : await autoAllocate(c, fam.id, d.amount_cents);
    const total = allocs.reduce((s, a) => s + a.amount_cents, 0);
    if (total !== d.amount_cents) throw new HttpError(400, `La répartition (${total / 100} MAD) doit être égale au montant reçu (${d.amount_cents / 100} MAD).`);
    const receipt = await nextReceiptNo(c, clubId, st.receipt_prefix, d.paid_on);
    const pay = (await c.query(`INSERT INTO school_payments(club_id,family_id,receipt_no,paid_on,amount_cents,method,account_id,reference,payer_name,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [clubId, fam.id, receipt, d.paid_on, d.amount_cents, d.method, accountId, d.reference ?? null, d.payer_name ?? fam.guardian1_name, d.notes ?? null, req.user.id])).rows[0];
    for (const a of allocs) {
      const ch = (await c.query(`SELECT ch.*, ch.amount_cents - ch.discount_cents - ${chargeBalanceSql} rest FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id
        WHERE ch.id=$1 AND ch.club_id=$2 AND k.family_id=$3`, [a.charge_id, clubId, fam.id])).rows[0];
      if (!ch) throw new HttpError(400, 'Échéance invalide pour cette famille.');
      if (ch.status === 'annulee') throw new HttpError(409, `Échéance annulée : ${ch.label}.`);
      if (a.amount_cents > Number(ch.rest)) throw new HttpError(400, `Le montant affecté dépasse le reste dû pour « ${ch.label} » (${Number(ch.rest) / 100} MAD).`);
      // paiement d'avance : l'échéance devient exigible (facturée) au moment où elle est payée
      if (ch.status === 'prevue') { await c.query(`UPDATE school_charges SET status='facturee' WHERE id=$1`, [ch.id]); await syncRevenue(c, ch.id); }
      const rr = (await c.query(`INSERT INTO revenue_receipts(revenue_id,receipt_date,amount_cents,account_id,method,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [ch.revenue_id, d.paid_on, a.amount_cents, accountId, `${d.method} – reçu ${receipt}`, req.user.id])).rows[0];
      await c.query('INSERT INTO school_payment_allocations(payment_id,charge_id,amount_cents,revenue_receipt_id) VALUES ($1,$2,$3,$4)', [pay.id, ch.id, a.amount_cents, rr.id]);
    }
    await audit(req, 'create', 'school_payments', pay.id, null, { recu: receipt, famille: fam.name, montant: d.amount_cents, mode: d.method, affectations: allocs }, null, c);
    return pay;
  });
  res.status(201).json(r);
}));
// Annulation d'un reçu : les encaissements correspondants sont retirés ; le numéro reste attribué (jamais réutilisé)
school.post('/school/payments/:id/cancel', requirePerm('school.validate'), ah(async (req: any, res) => {
  const d = parse(z.object({ reason: zText(300).min(5, 'Motif obligatoire (5 caractères minimum)') }), req.body);
  await tx(async (c) => {
    const p = (await c.query('SELECT * FROM school_payments WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)])).rows[0]; if (!p) throw new HttpError(404, 'Paiement introuvable.');
    if (p.cancelled_at) throw new HttpError(409, 'Reçu déjà annulé.');
    const rec = (await c.query('SELECT a.revenue_receipt_id FROM school_payment_allocations a WHERE a.payment_id=$1', [p.id])).rows;
    if ((await c.query('SELECT 1 FROM bank_movements WHERE receipt_id = ANY($1::int[])', [rec.map((x: any) => x.revenue_receipt_id)])).rows.length) throw new HttpError(409, 'Encaissement rapproché avec un relevé bancaire : annulez d’abord le rapprochement.');
    await c.query('UPDATE school_payment_allocations SET revenue_receipt_id=NULL WHERE payment_id=$1', [p.id]);
    await c.query('DELETE FROM revenue_receipts WHERE id = ANY($1::int[])', [rec.map((x: any) => x.revenue_receipt_id).filter(Boolean)]);
    await c.query('UPDATE school_payments SET cancelled_at=now(), cancelled_by=$2, cancel_reason=$3 WHERE id=$1', [p.id, req.user.id, d.reason]);
    await audit(req, 'cancel', 'school_payments', p.id, { recu: p.receipt_no, montant: p.amount_cents }, null, d.reason, c);
  });
  res.json({ ok: true });
}));
// Reçu numéroté (PDF)
school.get('/school/payments/:id/receipt', requirePerm('school.finance.read'), ah(async (req: any, res) => {
  const p = await one<any>(`SELECT p.*, f.name family_name, f.guardian1_name, a.name account_name, u.full_name created_by_name, c.name club_name, s.activity_name
    FROM school_payments p JOIN school_families f ON f.id=p.family_id JOIN bank_accounts a ON a.id=p.account_id LEFT JOIN users u ON u.id=p.created_by JOIN clubs c ON c.id=p.club_id LEFT JOIN school_settings s ON s.club_id=p.club_id
    WHERE p.id=$1 AND p.club_id=$2`, [req.params.id, cid(req)]);
  if (!p) throw new HttpError(404, 'Paiement introuvable.');
  const lines = await q<any>(`SELECT a.amount_cents, ch.label, k.last_name, k.first_name FROM school_payment_allocations a JOIN school_charges ch ON ch.id=a.charge_id
    JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id WHERE a.payment_id=$1 ORDER BY ch.due_date`, [p.id]);
  const F = pdfFonts(); const doc = new PDFDocument({ font: F.regular as any, size: 'A5', layout: 'landscape', margins: { top: 36, bottom: 36, left: 40, right: 40 }, info: { Title: `Reçu ${p.receipt_no}` } });
  doc.registerFont('R', F.regular as any); doc.registerFont('B', F.bold as any);
  const chunks: Buffer[] = []; doc.on('data', (b: Buffer) => chunks.push(b));
  doc.on('end', () => { res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="recu-${p.receipt_no}.pdf"`); res.end(Buffer.concat(chunks)); });
  const W = doc.page.width - 80; const mad = (c: number) => `${(Number(c) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} MAD`;
  const dfr = (x: any) => String(x).slice(0, 10).split('-').reverse().join('/');
  const logo = (await clubBrand(cid(req))).logo; const hasLogo = drawLogo(doc, logo, 40, 30, 46, 50); const LX = hasLogo ? 96 : 40;
  doc.font('B').fontSize(15).fillColor('#1f3a2e').text(p.club_name, LX, 36, { width: 260 }); doc.font('R').fontSize(10).fillColor('#444').text(p.activity_name ?? 'École de loisirs footballistique', LX, doc.y, { width: 260 });
  doc.font('B').fontSize(13).fillColor('#000').text(`REÇU N° ${p.receipt_no}`, 40, 36, { width: W, align: 'right' });
  doc.font('R').fontSize(10).text(`Date : ${dfr(p.paid_on)}`, 40, 56, { width: W, align: 'right' });
  if (p.cancelled_at) doc.font('B').fontSize(12).fillColor('#b91c1c').text(`ANNULÉ le ${dfr(new Date(p.cancelled_at).toISOString())} – ${p.cancel_reason}`, 40, 74, { width: W, align: 'right' }).fillColor('#000');
  doc.moveDown(2); doc.font('R').fontSize(11).text(`Reçu de : ${p.payer_name ?? p.guardian1_name} (${p.family_name})`, 40);
  doc.text(`Montant : `, { continued: true }).font('B').text(mad(p.amount_cents)); doc.font('R').text(`Mode de paiement : ${p.method}${p.reference ? ` – réf. ${p.reference}` : ''}`);
  doc.moveDown(0.6); doc.font('B').fontSize(10).text('Motif');
  for (const l of lines) doc.font('R').fontSize(10).text(`• ${l.last_name} ${l.first_name} – ${l.label}`, 50, doc.y, { width: W - 120, continued: false }).moveUp().text(mad(l.amount_cents), 40, doc.y, { width: W, align: 'right' });
  doc.moveDown(1.5); doc.fontSize(9).fillColor('#555').text(`Encaissé par ${p.created_by_name ?? '—'} · compte : ${p.account_name}. Reçu numéroté généré par l’application de contrôle de gestion du club ; il ne vaut pas facture.`, 40, doc.y, { width: W });
  doc.end();
}));

// Impayés (échéances facturées non soldées) et rappels
school.get('/school/unpaid', requirePerm('school.finance.read'), ah(async (req: any, res) => {
  await tx((c) => billDue(c, cid(req)));
  const today = todayCasablanca();
  const rows = await q<any>(`SELECT f.id family_id, f.name family_name, f.guardian1_name, f.guardian1_phone, ch.id charge_id, ch.label, ch.due_date, k.first_name, k.last_name,
      ch.amount_cents - ch.discount_cents - ${chargeBalanceSql}::bigint rest_cents
    FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id JOIN school_families f ON f.id=k.family_id
    WHERE ch.club_id=$1 AND ch.status='facturee' AND ch.amount_cents - ch.discount_cents - ${chargeBalanceSql} > 0 ORDER BY f.name, ch.due_date`, [cid(req)]);
  const by = new Map<number, any>();
  for (const r of rows) {
    const g = by.get(r.family_id) ?? { family_id: r.family_id, family_name: r.family_name, guardian: r.guardian1_name, phone: can(req, 'school.families') ? r.guardian1_phone : null, total_cents: 0, oldest_due: r.due_date, lines: [] as any[] };
    g.total_cents += Number(r.rest_cents); g.lines.push({ charge_id: r.charge_id, enfant: `${r.first_name} ${r.last_name}`, label: r.label, due_date: r.due_date, rest_cents: Number(r.rest_cents), days: Math.max(0, Math.round((Date.parse(today) - Date.parse(String(r.due_date))) / 86400000)) });
    by.set(r.family_id, g);
  }
  res.json([...by.values()].map((g) => ({ ...g, days_late: Math.max(...g.lines.map((l: any) => l.days)) })));
}));
school.get('/school/reminders', requirePerm('school.finance.read'), ah(async (req: any, res) => {
  res.json(await q(`SELECT r.*, f.name family_name, f.guardian1_phone, u.full_name created_by_name, v.full_name validated_by_name FROM school_reminders r JOIN school_families f ON f.id=r.family_id
    LEFT JOIN users u ON u.id=r.created_by LEFT JOIN users v ON v.id=r.validated_by WHERE r.club_id=$1 ORDER BY r.created_at DESC LIMIT 300`, [cid(req)]));
}));
school.post('/school/reminders/prepare', requirePerm('school.finance'), ah(async (req: any, res) => {
  const d = parse(z.object({ family_ids: z.array(zId).max(500).optional(), min_days: z.number().int().min(0).max(365).optional() }), req.body);
  const n = await tx(async (c) => {
    await billDue(c, cid(req));
    const st = await settingsOf(c, cid(req)); const club = (await c.query('SELECT name FROM clubs WHERE id=$1', [cid(req)])).rows[0];
    const today = todayCasablanca(); const minDays = d.min_days ?? 0;
    const rows = (await c.query(`SELECT f.id, f.guardian1_name, ch.label, k.first_name, ch.due_date, ch.amount_cents - ch.discount_cents - ${chargeBalanceSql} rest
      FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id JOIN school_families f ON f.id=k.family_id
      WHERE ch.club_id=$1 AND ch.status='facturee' AND ch.due_date <= $2::date - $3::int AND ch.amount_cents - ch.discount_cents - ${chargeBalanceSql} > 0`, [cid(req), today, minDays])).rows;
    const by = new Map<number, any[]>(); for (const r of rows) if (!d.family_ids || d.family_ids.includes(r.id)) by.set(r.id, [...(by.get(r.id) ?? []), r]);
    let k = 0;
    for (const [fid, ls] of by) {
      if ((await c.query(`SELECT 1 FROM school_reminders WHERE family_id=$1 AND status IN ('a_valider','valide')`, [fid])).rows.length) continue;   // un rappel en attente suffit
      const total = ls.reduce((s, l) => s + Number(l.rest), 0);
      const msg = (st.reminder_text || DEFAULT_REMINDER).replace(/\{parent\}/g, ls[0].guardian1_name).replace(/\{montant\}/g, (total / 100).toLocaleString('fr-FR'))
        .replace(/\{enfants\}/g, [...new Set(ls.map((l) => l.first_name))].join(' et ')).replace(/\{club\}/g, club.name).replace(/\{detail\}/g, ls.map((l) => l.label).join(', '));
      await c.query('INSERT INTO school_reminders(club_id,family_id,amount_cents,message,created_by) VALUES ($1,$2,$3,$4,$5)', [cid(req), fid, total, msg, req.user.id]); k++;
    }
    await audit(req, 'create', 'school_reminders', null, null, { rappels_prepares: k }, null, c);
    return k;
  });
  res.json({ ok: true, prepared: n });
}));
school.post('/school/reminders/:id/:action', requirePerm('school.finance'), ah(async (req: any, res) => {
  const action = String(req.params.action);
  const r = await one<any>('SELECT * FROM school_reminders WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!r) throw new HttpError(404, 'Rappel introuvable.');
  if (action === 'validate') {
    if (!can(req, 'school.validate')) throw new HttpError(403, 'Validation réservée au responsable.');
    if (r.status !== 'a_valider') throw new HttpError(409, 'Rappel déjà traité.');
    const msg = req.body?.message ? parse(zText(2000).min(10), req.body.message) : r.message;
    await q(`UPDATE school_reminders SET status='valide', message=$2, validated_by=$3, validated_at=now() WHERE id=$1`, [r.id, msg, req.user.id]);
  } else if (action === 'sent') {
    if (r.status !== 'valide') throw new HttpError(409, 'Un rappel doit être validé par le responsable avant l’envoi.');
    await q(`UPDATE school_reminders SET status='envoye', sent_at=now(), channel=$2 WHERE id=$1`, [r.id, String(req.body?.channel ?? 'WhatsApp').slice(0, 40)]);
  } else if (action === 'cancel') {
    await q(`UPDATE school_reminders SET status='annule' WHERE id=$1 AND status IN ('a_valider','valide')`, [r.id]);
  } else throw new HttpError(404, 'Action inconnue.');
  await audit(req, action, 'school_reminders', r.id, { status: r.status }, null);
  res.json({ ok: true });
}));

// ------------------------------------------------------------ Équipements et stock
const stockSql = 'school_item_stock(i.id, NULL)';   // registre commun pour un article relié au catalogue, mouvements de l'école sinon
/** Store en service : le stock de l'école est l'espace « École » du registre commun ; l'article est relié au catalogue à sa première opération. Sinon, l'école tient son stock seule. */
async function registry(req: any, c: any, itemId: number): Promise<{ x: Ctx; variantId: number } | null> {
  if (!(await c.query('SELECT 1 FROM store_settings WHERE club_id=$1', [cid(req)])).rows.length) return null;
  const x = await openStore(req, c); await adoptSchoolItems(x, itemId); return { x, variantId: (await c.query('SELECT variant_id FROM school_items WHERE id=$1', [itemId])).rows[0]?.variant_id };
}
school.get('/school/items', requirePerm('school.read'), ah(async (req: any, res) => {
  if (!can(req, 'school.stock') && !can(req, 'school.finance.read')) throw new HttpError(403, 'Accès réservé au responsable des équipements.');
  res.json(await q(`SELECT i.*, ${stockSql} stock, ${stockSql} * COALESCE(i.unit_cost_cents,0) stock_value_cents,
      (SELECT COALESCE(-SUM(m.quantity),0)::int FROM school_stock_moves m WHERE m.item_id=i.id AND m.type IN ('remise','retour')) distributed
    FROM school_items i WHERE i.club_id=$1 ORDER BY i.designation, i.size`, [cid(req)]));
}));
const itemSchema = z.object({ reference: zText(40).min(1), designation: zText(120).min(2), kind: z.enum(['tenue', 'materiel']), size: opt(zText(20)), unit_cost_cents: opt(zCentsPos), sale_price_cents: opt(zCentsPos), supplier: opt(zText(120)), min_quantity: z.number().int().min(0).max(10000).optional(), active: z.boolean().optional() });
school.post('/school/items', requirePerm('school.stock'), ah(async (req: any, res) => {
  const d = parse(itemSchema, req.body); const keys = Object.keys(d);
  const row = await one(`INSERT INTO school_items(club_id,${keys.join(',')}) VALUES ($1,${keys.map((_, i) => `$${i + 2}`).join(',')}) RETURNING *`, [cid(req), ...keys.map((k) => (d as any)[k])]);
  await audit(req, 'create', 'school_items', (row as any).id, null, row); res.status(201).json(row);
}));
school.put('/school/items/:id', requirePerm('school.stock'), ah(async (req: any, res) => {
  const d = parse(itemSchema.partial(), req.body); const before = await one<any>('SELECT * FROM school_items WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!before) throw new HttpError(404, 'Article introuvable.');
  if (before.variant_id) for (const k of ['reference', 'designation', 'size', 'unit_cost_cents'] as const) if (d[k] !== undefined && (d[k] ?? null) !== (before[k] ?? null)) throw new HttpError(409, 'Cet article est relié au catalogue : modifiez son nom, sa référence, sa taille ou son coût depuis Store > Catalogue.');
  const keys = Object.keys(d); if (!keys.length) return res.json(before);
  const row = await one(`UPDATE school_items SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [before.id, ...keys.map((k) => (d as any)[k])]);
  await audit(req, 'update', 'school_items', before.id, before, row); res.json(row);
}));
school.get('/school/stock/moves', requirePerm('school.stock'), ah(async (req: any, res) => {
  // opérations du module École, et mouvements du registre commun faits ailleurs (réceptions, transferts, inventaires)
  res.json(await q(`SELECT * FROM (SELECT m.id, m.item_id, m.move_date, m.type, m.quantity, m.unit_cost_cents, m.enrollment_id, m.notes, m.created_at, i.designation, i.reference, i.size, k.last_name, k.first_name, ex.reference expense_reference, u.full_name created_by_name FROM school_stock_moves m JOIN school_items i ON i.id=m.item_id
    LEFT JOIN school_enrollments e ON e.id=m.enrollment_id LEFT JOIN school_children k ON k.id=e.child_id LEFT JOIN expenses ex ON ex.id=m.expense_id LEFT JOIN users u ON u.id=m.created_by
    WHERE m.club_id=$1
    UNION ALL SELECT -r.id, i.id, r.move_date, CASE WHEN r.type IN ('reception','achat') THEN 'achat' WHEN r.type='dotation' THEN 'remise' WHEN r.type='retour_dotation' THEN 'retour' ELSE 'ajustement' END, r.qty, NULL, NULL, r.reason, r.moved_at, i.designation, i.reference, i.size, NULL, NULL, r.doc_ref, r.user_label
      FROM store_moves r JOIN school_items i ON i.variant_id=r.variant_id WHERE r.club_id=$1 AND NOT EXISTS (SELECT 1 FROM school_stock_moves y WHERE y.move_id=r.id)) z ORDER BY z.move_date DESC, z.created_at DESC LIMIT 500`, [cid(req)]));
}));
// Achat : entrée en stock et UNE dépense du département de l'école (catégorie matériel et équipements)
school.post('/school/stock/purchase', requirePerm('school.stock'), ah(async (req: any, res) => {
  const d = parse(z.object({ item_id: zId, quantity: z.number().int().positive().max(100000), unit_cost_cents: zCentsPos, move_date: zDate, supplier: opt(zText(120)), invoice_ref: opt(zText(60)), record_expense: z.boolean().default(true), notes: opt(zText(500)) }), req.body);
  await assertPeriodOpen(cid(req), d.move_date);
  const r = await tx(async (c) => {
    const st = await settingsOf(c, cid(req));
    const it = (await c.query('SELECT * FROM school_items WHERE id=$1 AND club_id=$2', [d.item_id, cid(req)])).rows[0]; if (!it) throw new HttpError(404, 'Article introuvable.');
    let expenseId: number | null = null;
    if (d.record_expense && d.quantity * d.unit_cost_cents > 0) {
      const cat = (await c.query(`SELECT id FROM categories WHERE club_id=$1 AND kind='depense' AND code='ECO_MAT'`, [cid(req)])).rows[0]; if (!cat) throw new HttpError(409, 'Catégorie « École – Matériel et équipements » absente : réinitialisez l’école.');
      const total = d.quantity * d.unit_cost_cents;
      const ref = `ECO-ACH-${Date.now().toString(36).toUpperCase()}`;
      expenseId = (await c.query(`INSERT INTO expenses(club_id,reference,category_id,department_id,commitment_date,committed_cents,invoiced_cents,invoice_date,due_date,notes,data_origin,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$6,$5,$5,$7,'ecole',$8) RETURNING id`, [cid(req), ref, cat.id, st.department_id, d.move_date, total, `Achat école : ${d.quantity} × ${it.designation}${it.size ? ` (${it.size})` : ''}${d.supplier ? ` – ${d.supplier}` : ''}${d.invoice_ref ? ` – facture ${d.invoice_ref}` : ''}`, req.user.id])).rows[0].id;
    }
    const g = await registry(req, c, it.id); const mv = g ? await applyMove(g.x, { variantId: g.variantId, type: 'achat', qty: d.quantity, cost: d.quantity * d.unit_cost_cents, date: d.move_date, reason: `Achat de l’école${d.supplier ? ` – ${d.supplier}` : ''}`, doc: { type: 'entree', ref: d.invoice_ref ?? null } }) : null;
    const m = (await c.query(`INSERT INTO school_stock_moves(club_id,item_id,move_date,type,quantity,unit_cost_cents,expense_id,supplier,notes,created_by,move_id) VALUES ($1,$2,$3,'achat',$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [cid(req), it.id, d.move_date, d.quantity, d.unit_cost_cents, expenseId, d.supplier ?? it.supplier, d.notes ?? null, req.user.id, mv?.id ?? null])).rows[0];
    await c.query('UPDATE school_items SET unit_cost_cents=CASE WHEN variant_id IS NULL THEN $2 ELSE unit_cost_cents END, supplier=COALESCE($3, supplier) WHERE id=$1', [it.id, d.unit_cost_cents, d.supplier ?? null]);
    await audit(req, 'create', 'school_stock_moves', m.id, null, { achat: m, depense: expenseId }, null, c);
    return m;
  });
  res.status(201).json(r);
}));
// Remise d'un équipement à un enfant : une tenue n'est remise qu'une fois par inscription (sauf seconde tenue explicite)
// et n'est jamais facturée deux fois : elle est rattachée à l'échéance « tenue » existante ; sinon une seule échéance est créée.
school.post('/school/stock/issue', requirePerm('school.stock'), ah(async (req: any, res) => {
  const d = parse(z.object({ item_id: zId, enrollment_id: zId, quantity: z.number().int().positive().max(20).default(1), move_date: zDate, second: z.boolean().optional(), bill_second: z.boolean().optional(), reason: opt(zText(300)) }), req.body);
  const r = await tx(async (c) => {
    const it = (await c.query(`SELECT i.*, ${stockSql} stock FROM school_items i WHERE i.id=$1 AND i.club_id=$2`, [d.item_id, cid(req)])).rows[0]; if (!it) throw new HttpError(404, 'Article introuvable.');
    const e = (await c.query(`SELECT e.*, k.last_name || ' ' || k.first_name child_name FROM school_enrollments e JOIN school_children k ON k.id=e.child_id WHERE e.id=$1 AND e.club_id=$2`, [d.enrollment_id, cid(req)])).rows[0]; if (!e) throw new HttpError(404, 'Inscription introuvable.');
    if (it.stock < d.quantity) throw new HttpError(409, `Rupture de stock : ${it.stock} disponible(s) pour « ${it.designation}${it.size ? ` (${it.size})` : ''} ».`);
    const g = await registry(req, c, it.id);
    if (g) {   // même opération que depuis Store > Distributions
      await createIssues(g.x, { date: d.move_date, notes: d.reason ?? null, second: d.second, bill_second: d.bill_second, beneficiaries: [{ kind: 'enfant', enrollment_id: e.id, lines: [{ variant_id: g.variantId, qty: d.quantity }] }] });
      return (await c.query('SELECT * FROM school_stock_moves WHERE item_id=$1 AND enrollment_id=$2 ORDER BY id DESC LIMIT 1', [it.id, e.id])).rows[0];
    }
    const chargeId = await chargeForIssue(c, cid(req), req.user.id, it, e, d);
    const m = (await c.query(`INSERT INTO school_stock_moves(club_id,item_id,move_date,type,quantity,unit_cost_cents,enrollment_id,charge_id,notes,created_by) VALUES ($1,$2,$3,'remise',$4,$5,$6,$7,$8,$9) RETURNING *`,
      [cid(req), it.id, d.move_date, -d.quantity, it.unit_cost_cents, e.id, chargeId, d.reason ?? null, req.user.id])).rows[0];
    await audit(req, 'create', 'school_stock_moves', m.id, null, { remise: it.designation, enfant: e.child_name, echeance: chargeId }, d.reason ?? null, c);
    return m;
  });
  res.status(201).json(r);
}));
school.post('/school/stock/adjust', requirePerm('school.stock'), ah(async (req: any, res) => {
  const d = parse(z.object({ item_id: zId, quantity: z.number().int().refine((x) => x !== 0, 'Quantité non nulle'), move_date: zDate, type: z.enum(['retour', 'ajustement']), enrollment_id: opt(zId), reason: zText(300).min(5, 'Motif obligatoire') }), req.body);
  const it = await one<any>(`SELECT i.*, ${stockSql} stock FROM school_items i WHERE i.id=$1 AND i.club_id=$2`, [d.item_id, cid(req)]); if (!it) throw new HttpError(404, 'Article introuvable.');
  if (it.stock + d.quantity < 0) throw new HttpError(409, 'Le stock ne peut pas devenir négatif.');
  const done = await tx(async (c) => {
    const g = await registry(req, c, it.id); if (!g) return null;
    if (d.type === 'retour' && d.enrollment_id && d.quantity > 0) {   // restitution d'un équipement remis : rattachée à sa distribution
      let left = d.quantity; for (const l of (await c.query(`SELECT l.id, l.issue_id, l.qty-COALESCE((SELECT SUM(qty) FROM store_issue_returns WHERE line_id=l.id),0)::int held FROM store_issue_lines l JOIN store_issues i ON i.id=l.issue_id WHERE i.enrollment_id=$1 AND l.variant_id=$2 ORDER BY l.id DESC`, [d.enrollment_id, g.variantId])).rows) { const n = Math.min(left, l.held); if (n > 0) { await returnIssue(g.x, l.issue_id, { date: d.move_date, note: d.reason, lines: [{ line_id: l.id, qty: n, condition: 'reutilisable' }] }); left -= n; } }
      if (left === 0) return (await c.query('SELECT * FROM school_stock_moves WHERE item_id=$1 ORDER BY id DESC LIMIT 1', [it.id])).rows[0];
      if (left < d.quantity) throw new HttpError(409, `Seulement ${d.quantity - left} équipement(s) de ce type restent à rendre par cet enfant.`);
    }
    const mv = await applyMove(g.x, { variantId: g.variantId, type: d.quantity < 0 ? 'inventaire_moins' : d.type === 'retour' ? 'reintegration' : 'inventaire_plus', qty: Math.abs(d.quantity), date: d.move_date, reason: d.reason, doc: { type: d.quantity < 0 ? 'sortie' : 'entree' } });
    const m = (await c.query(`INSERT INTO school_stock_moves(club_id,item_id,move_date,type,quantity,unit_cost_cents,enrollment_id,notes,created_by,move_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [cid(req), it.id, d.move_date, d.type, d.quantity, it.unit_cost_cents, d.enrollment_id ?? null, d.reason, req.user.id, mv.id])).rows[0];
    await audit(req, 'create', 'school_stock_moves', m.id, null, m, d.reason, c); return m;
  });
  if (done) return res.status(201).json(done);
  const m = await one<any>(`INSERT INTO school_stock_moves(club_id,item_id,move_date,type,quantity,unit_cost_cents,enrollment_id,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [cid(req), it.id, d.move_date, d.type, d.quantity, it.unit_cost_cents, d.enrollment_id ?? null, d.reason, req.user.id]);
  await audit(req, 'create', 'school_stock_moves', m.id, null, m, d.reason); res.status(201).json(m);
}));

// ------------------------------------------------------------ Entraînements, éducateurs, présences
school.post('/school/sessions/plan', requirePerm('youth.write'), ah(async (req: any, res) => {
  const d = parse(z.object({ from: zDate, to: zDate, category_ids: z.array(zId).max(50).optional() }), req.body);
  if (d.to < d.from || Date.parse(d.to) - Date.parse(d.from) > 190 * 86400000) throw new HttpError(400, 'Période invalide (6 mois au plus).');
  const n = await tx(async (c) => {
    const st = await settingsOf(c, cid(req));
    const cats = (await c.query('SELECT id FROM youth_categories WHERE club_id=$1 AND department_id=$2', [cid(req), st.department_id])).rows.map((x: any) => x.id).filter((x: number) => !d.category_ids || d.category_ids.includes(x));
    let k = 0;
    for (let t = Date.parse(d.from); t <= Date.parse(d.to); t += 86400000) {
      const date = new Date(t).toISOString().slice(0, 10); const wd = ((new Date(t).getUTCDay() + 6) % 7) + 1;
      for (const slot of (st.schedule ?? []).filter((s: any) => s.jour === wd)) for (const cat of cats) {
        if ((await c.query('SELECT 1 FROM training_sessions WHERE youth_category_id=$1 AND session_date=$2 AND COALESCE(start_time,\'\')=$3', [cat, date, slot.debut])).rows.length) continue;
        await c.query(`INSERT INTO training_sessions(youth_category_id,session_date,theme,kind,start_time,end_time) VALUES ($1,$2,'Entraînement','entrainement',$3,$4)`, [cat, date, slot.debut, slot.fin]); k++;
      }
    }
    await audit(req, 'create', 'training_sessions', null, null, { seances_planifiees: k, du: d.from, au: d.to }, 'Planification des entraînements de l’école', c);
    return k;
  });
  res.json({ ok: true, created: n });
}));
school.get('/school/educators', requirePerm('school.read'), ah(async (req: any, res) => {
  res.json(await q(`SELECT e.*, u.full_name user_name FROM school_educators e LEFT JOIN users u ON u.id=e.user_id WHERE e.club_id=$1 ORDER BY e.full_name`, [cid(req)]));
}));
const eduSchema = z.object({ full_name: zText(120).min(2), phone: opt(zText(30)), user_id: opt(zId), category_ids: z.array(zId).max(20), active: z.boolean().optional() });
school.post('/school/educators', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(eduSchema, req.body);
  const row = await one(`INSERT INTO school_educators(club_id,full_name,phone,user_id,category_ids,active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [cid(req), d.full_name, d.phone ?? null, d.user_id ?? null, d.category_ids, d.active ?? true]);
  await audit(req, 'create', 'school_educators', (row as any).id, null, row); res.status(201).json(row);
}));
school.put('/school/educators/:id', requirePerm('school.write'), ah(async (req: any, res) => {
  const d = parse(eduSchema.partial(), req.body); const before = await one<any>('SELECT * FROM school_educators WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!before) throw new HttpError(404, 'Éducateur introuvable.');
  const keys = Object.keys(d); if (!keys.length) return res.json(before);
  const row = await one(`UPDATE school_educators SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`, [before.id, ...keys.map((k) => (d as any)[k])]);
  await audit(req, 'update', 'school_educators', before.id, before, row); res.json(row);
}));
school.get('/school/attendance', requirePerm('school.read'), ah(async (req: any, res) => {
  const st = await one<any>('SELECT department_id FROM school_settings WHERE club_id=$1', [cid(req)]);
  const from = String(req.query.from || '1900-01-01'), to = String(req.query.to || '2999-12-31');
  const cats = await q<any>(`SELECT y.id, y.name, COUNT(DISTINCT s.id)::int seances, COUNT(a.*)::int pointages, COUNT(a.*) FILTER (WHERE a.present)::int presents,
      ROUND(100.0 * COUNT(a.*) FILTER (WHERE a.present) / NULLIF(COUNT(a.*),0), 1) taux,
      (SELECT COUNT(*)::int FROM school_enrollments e WHERE e.youth_category_id=y.id AND e.status IN ('complet','actif','dossier_en_cours')) inscrits
    FROM youth_categories y LEFT JOIN training_sessions s ON s.youth_category_id=y.id AND s.session_date BETWEEN $3 AND $4 LEFT JOIN attendances a ON a.session_id=s.id
    WHERE y.club_id=$1 AND y.department_id=$2 GROUP BY y.id ORDER BY y.name`, [cid(req), st?.department_id ?? -1, from, to]);
  const children = await q<any>(`SELECT k.id, k.code, k.last_name, k.first_name, y.name category_name, COUNT(a.*)::int pointages, COUNT(a.*) FILTER (WHERE a.present)::int presents,
      ROUND(100.0 * COUNT(a.*) FILTER (WHERE a.present) / NULLIF(COUNT(a.*),0), 1) taux
    FROM school_children k JOIN players p ON p.id=k.player_id LEFT JOIN youth_categories y ON y.id=p.youth_category_id
    LEFT JOIN attendances a ON a.player_id=p.id AND a.session_id IN (SELECT id FROM training_sessions WHERE session_date BETWEEN $2 AND $3)
    WHERE k.club_id=$1 GROUP BY k.id, y.name ORDER BY y.name, k.last_name`, [cid(req), from, to]);
  res.json({ categories: cats, children });
}));

// ------------------------------------------------------------ Tableau de bord (filtres : période, catégorie, type de frais)
school.get('/school/dashboard', requirePerm('school.read'), ah(async (req: any, res) => {
  res.json(await schoolDashboard(cid(req), can(req, 'school.finance.read'), req.query as any));
}));
/** Tableau de bord de l'école (écran et état PDF). Les montants financiers ne sont calculés que si `fin` est vrai. */
export async function schoolDashboard(clubId: number, fin: boolean, query: { from?: string; to?: string; category_id?: any; fee_code?: string; season_id?: any }) {
  const req = { query };
  const st = await one<any>('SELECT * FROM school_settings WHERE club_id=$1', [clubId]);
  if (!st) return { initialized: false } as any;
  await tx((c) => billDue(c, clubId));
  const today = todayCasablanca();
  const from = String(req.query.from || st.start_date || '1900-01-01'); const to = String(req.query.to || today);
  const cat = req.query.category_id ? Number(req.query.category_id) : null; const fee = req.query.fee_code ? String(req.query.fee_code) : null;
  const seasonId = req.query.season_id ? Number(req.query.season_id) : null;
  const ef = `${seasonId ? ` AND e.season_id=${seasonId}` : ''}${cat ? ` AND e.youth_category_id=${cat}` : ''}`;
  const counts = await one<any>(`SELECT COUNT(*) FILTER (WHERE e.status <> 'termine')::int inscrits, COUNT(*) FILTER (WHERE e.status='actif')::int actifs,
      COUNT(*) FILTER (WHERE e.status <> 'termine' AND EXISTS (SELECT 1 FROM school_documents d WHERE d.enrollment_id=e.id AND (d.status<>'recu' OR (d.expires_on IS NOT NULL AND d.expires_on < CURRENT_DATE))))::int dossiers_incomplets,
      COUNT(DISTINCT k.family_id) FILTER (WHERE e.status <> 'termine')::int familles
    FROM school_enrollments e JOIN school_children k ON k.id=e.child_id WHERE e.club_id=$1${ef}`, [clubId]);
  const presence = await one<any>(`SELECT COUNT(a.*)::int pointages, ROUND(100.0 * COUNT(a.*) FILTER (WHERE a.present) / NULLIF(COUNT(a.*),0), 1) taux, COUNT(DISTINCT s.id)::int seances
    FROM training_sessions s JOIN youth_categories y ON y.id=s.youth_category_id LEFT JOIN attendances a ON a.session_id=s.id
    WHERE y.club_id=$1 AND y.department_id=$2 AND s.session_date BETWEEN $3 AND $4${cat ? ` AND y.id=${cat}` : ''}`, [clubId, st.department_id, from, to]);
  const out: any = { initialized: true, period: { from, to }, counts, presence: presence.pointages ? presence : null };
  if (fin) {
    const cf = `ch.club_id=$1 AND ch.status <> 'annulee'${fee ? ` AND f.code='${fee.replace(/[^a-z0-9_]/g, '')}'` : ''}${ef}`;
    const base = `FROM school_charges ch JOIN school_fee_types f ON f.id=ch.fee_type_id JOIN school_enrollments e ON e.id=ch.enrollment_id WHERE ${cf}`;
    const fin = await one<any>(`SELECT
        COALESCE(SUM(ch.amount_cents - ch.discount_cents) FILTER (WHERE ch.due_date BETWEEN $2 AND $3),0)::bigint prevu,
        COALESCE(SUM(ch.amount_cents - ch.discount_cents) FILTER (WHERE ch.status='facturee' AND ch.due_date BETWEEN $2 AND $3),0)::bigint facture,
        COALESCE(SUM(ch.discount_cents) FILTER (WHERE ch.due_date BETWEEN $2 AND $3),0)::bigint remises,
        COALESCE(SUM(ch.amount_cents - ch.discount_cents - ${chargeBalanceSql}) FILTER (WHERE ch.status='facturee' AND ch.due_date <= $3),0)::bigint impayes,
        COUNT(*) FILTER (WHERE ch.due_date BETWEEN $2 AND $3)::int nb ${base}`, [clubId, from, to]);
    const enc = await one<any>(`SELECT COALESCE(SUM(a.amount_cents),0)::bigint encaisse,
        COALESCE(SUM(a.amount_cents) FILTER (WHERE ch.status='facturee' AND ch.due_date BETWEEN $2 AND $3),0)::bigint encaisse_sur_facture
      FROM school_payment_allocations a JOIN school_payments p ON p.id=a.payment_id AND p.cancelled_at IS NULL
      JOIN school_charges ch ON ch.id=a.charge_id JOIN school_fee_types f ON f.id=ch.fee_type_id JOIN school_enrollments e ON e.id=ch.enrollment_id
      WHERE ${cf} AND p.paid_on BETWEEN $2 AND $3`, [clubId, from, to]);
    const byFee = await q(`SELECT f.code, f.label, COALESCE(SUM(ch.amount_cents - ch.discount_cents) FILTER (WHERE ch.status='facturee'),0)::bigint facture,
        COALESCE(SUM(${chargeBalanceSql}) FILTER (WHERE ch.status='facturee'),0)::bigint encaisse ${base} AND ch.due_date BETWEEN $2 AND $3 GROUP BY f.code, f.label, f.sort ORDER BY f.sort`, [clubId, from, to]);
    // dépenses comptabilisées du département de l'école (catégorie de jeunes : dépenses de la catégorie + part des dépenses communes)
    const exp = await q<any>(`SELECT c.name nature, COALESCE(SUM(x.invoiced_cents),0)::bigint montant, COALESCE(SUM(x.invoiced_cents) FILTER (WHERE x.youth_category_id IS NULL),0)::bigint commun,
        COALESCE(SUM(x.invoiced_cents) FILTER (WHERE x.youth_category_id = $5),0)::bigint propre
      FROM expenses x JOIN categories c ON c.id=x.category_id WHERE x.club_id=$1 AND x.department_id=$2 AND NOT x.cancelled AND x.invoice_date BETWEEN $3 AND $4 GROUP BY c.name ORDER BY 2 DESC`, [clubId, st.department_id, from, to, cat ?? -1]);
    const totalExp = exp.reduce((s, x) => s + Number(x.montant), 0);
    let costBase = totalExp;
    if (cat) {   // clé de répartition des dépenses communes : nombre d'enfants inscrits de la catégorie / total
      const share = await one<any>(`SELECT COUNT(*) FILTER (WHERE youth_category_id=$2)::numeric / NULLIF(COUNT(*),0) s FROM school_enrollments WHERE club_id=$1 AND status <> 'termine'`, [clubId, cat]);
      costBase = exp.reduce((s, x) => s + Number(x.propre), 0) + Math.round(exp.reduce((s, x) => s + Number(x.commun), 0) * Number(share?.s ?? 0));
    }
    const stock = await one<any>(`SELECT COALESCE(SUM(GREATEST(${stockSql},0) * COALESCE(i.unit_cost_cents,0)),0)::bigint v, COUNT(*) FILTER (WHERE ${stockSql} <= i.min_quantity AND i.active)::int ruptures FROM school_items i WHERE i.club_id=$1`, [clubId]);
    const n = Number(counts.inscrits);
    const facturedPeriod = Number(fin.facture);
    out.finance = {
      prevu_cents: fin.nb ? Number(fin.prevu) : null, facture_cents: fin.nb ? facturedPeriod : null, encaisse_cents: Number(enc.encaisse), impayes_cents: Number(fin.impayes), remises_cents: Number(fin.remises),
      taux_recouvrement: facturedPeriod > 0 ? round2((Number(enc.encaisse_sur_facture) / facturedPeriod) * 100) : null,
      depenses_cents: exp.length ? costBase : null, depenses_par_nature: exp.map((x) => ({ nature: x.nature, montant_cents: Number(x.montant) })),
      cout_moyen_enfant_cents: exp.length && n > 0 ? Math.round(costBase / n) : null,
      resultat_cents: exp.length ? facturedPeriod - costBase : null,   // sans dépense saisie, le résultat n'est pas calculable
      stock_value_cents: Number(stock.v), ruptures: stock.ruptures, par_frais: byFee,
      methode: 'Résultat = recettes facturées (montants nets de remises) − dépenses comptabilisées du département École de loisirs sur la période (achats d’équipement compris, à la date de facture). Les dépenses communes sont réparties entre catégories au prorata du nombre d’enfants inscrits. Les encaissements n’entrent pas dans le résultat ; ils mesurent le recouvrement.',
    };
    const budget = await one<any>(`WITH v AS (SELECT DISTINCT ON (b.id) bv.id FROM budgets b JOIN budget_versions bv ON bv.budget_id=b.id WHERE b.club_id=$1 AND bv.status='approuve' ORDER BY b.id, bv.version_no DESC)
      SELECT COALESCE(SUM(bl.amount_cents) FILTER (WHERE c.kind='recette'),0)::bigint recettes, COALESCE(SUM(bl.amount_cents) FILTER (WHERE c.kind='depense'),0)::bigint depenses, COUNT(*)::int n
      FROM budget_lines bl JOIN v ON v.id=bl.version_id JOIN categories c ON c.id=bl.category_id WHERE bl.department_id=$2 AND bl.month BETWEEN $3 AND $4`, [clubId, st.department_id, monthOf(from), to]);
    out.finance.budget = budget.n ? { recettes_cents: Number(budget.recettes), depenses_cents: Number(budget.depenses) } : null;
  }
  return out;
}

// ------------------------------------------------------------ Suppression d'un enfant ou d'une famille (corbeille)
school.delete('/school/children/:id', requirePerm('school.write'), ah(async (req: any, res) => {
  const k = await one<any>('SELECT * FROM school_children WHERE id=$1 AND club_id=$2', [req.params.id, cid(req)]); if (!k) throw new HttpError(404, 'Enfant introuvable.');
  const paid = await one<any>(`SELECT COUNT(*)::int n FROM school_payment_allocations a JOIN school_charges ch ON ch.id=a.charge_id JOIN school_enrollments e ON e.id=ch.enrollment_id WHERE e.child_id=$1`, [k.id]);
  if (paid.n) throw new HttpError(409, 'Des paiements ont été enregistrés pour cet enfant : passez son inscription à « terminée » plutôt que de le supprimer (les reçus doivent rester).');
  const r = await tx((c) => executeDeletion(c, req, 'school_children', k.id, String(req.body?.reason ?? '').trim() || null));
  res.json(r);
}));
export { addMonths };
