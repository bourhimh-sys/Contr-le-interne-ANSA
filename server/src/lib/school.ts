// École de loisirs footballistique : paramétrage, échéancier, synchronisation avec les recettes du club, paiements.
//
// RÈGLES FINANCIÈRES
//  - Chaque échéance (school_charges) correspond à UNE recette du club (revenues, data_origin = 'ecole', référence ECO-…).
//      prévue   : revenues.planned_cents = montant net, due_cents NULL (recette attendue, pas encore exigible)
//      facturée : due_cents = montant net, due_date = échéance (créance née ; automatique le jour de l'échéance)
//      annulée  : revenues.cancelled = TRUE (motif conservé)
//  - Montant net = tarif − remise (remise exceptionnelle : motif et validation obligatoires).
//  - Un paiement (school_payments, reçu numéroté) est affecté à une ou plusieurs échéances de la famille ;
//    chaque affectation crée UN encaissement du club (revenue_receipts). Encaissé = somme des affectations.
//  - Créance = facturé − encaissé. Une échéance non payée n'est jamais comptée comme encaissée.
//  - Ces lignes sont celles du contrôle de gestion du club : aucune double saisie, aucun double comptage.
//    Elles ne se modifient que depuis le module École (les écrans financiers généraux les refusent).
import { HttpError } from './http.js';
import { todayCasablanca } from './kpi-core.js';

type Db = { query: (sql: string, p?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
const one = async (c: Db, sql: string, p: any[] = []) => (await c.query(sql, p)).rows[0];
const all = async (c: Db, sql: string, p: any[] = []) => (await c.query(sql, p)).rows;

// ------------------------------------------------------------ Dates
const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export function addMonths(date: string, n: number) {
  const [y, m] = date.split('-').map(Number); const t = y * 12 + (m - 1) + n;
  return ymd(Math.floor(t / 12), (t % 12) + 1, 1);
}
export const monthOf = (date: string) => date.slice(0, 7) + '-01';
export function endOfMonth(date: string) { const n = addMonths(monthOf(date), 1); const d = new Date(n + 'T00:00:00Z'); d.setUTCDate(0); return d.toISOString().slice(0, 10); }
const max = (a: string, b: string) => (a > b ? a : b);

// ------------------------------------------------------------ Paramétrage initial (explicite, par l'administrateur)
export const DEFAULT_FEES = [
  { code: 'inscription', label: 'Frais d’inscription', amount: 300_00, periodicity: 'saison', cat: ['ECO_INS', 'École – Inscriptions'], pass: false, mandatory: true },
  { code: 'assurance', label: 'Assurance', amount: 100_00, periodicity: 'saison', cat: ['ECO_ASS', 'École – Assurance'], pass: true, mandatory: true },
  { code: 'licence', label: 'Licence (trimestre)', amount: 600_00, periodicity: 'trimestre', cat: ['ECO_LIC', 'École – Licences'], pass: true, mandatory: true },
  { code: 'cotisation', label: 'Cotisation mensuelle', amount: 250_00, periodicity: 'mois', cat: ['ECO_COT', 'École – Cotisations'], pass: false, mandatory: true },
  { code: 'tenue', label: 'Tenue sportive', amount: 200_00, periodicity: 'unique', cat: ['ECO_TEN', 'École – Tenues'], pass: false, mandatory: false },
] as const;
export const EXPENSE_CATEGORIES: [string, string][] = [
  ['ECO_ENC', 'École – Encadrement (éducateurs)'], ['ECO_TER', 'École – Location des terrains'], ['ECO_TRA', 'École – Transport'],
  ['ECO_MAT', 'École – Matériel et équipements'], ['ECO_REV', 'École – Licences et assurances reversées'], ['ECO_AUT', 'École – Autres charges'],
];
export const DOC_TYPES = ['contrat', 'photos', 'piece_identite', 'autorisation', 'certificat_medical'] as const;
export const DOC_LABELS: Record<string, string> = { contrat: 'Contrat d’adhésion signé', photos: 'Trois photos d’identité', piece_identite: 'Pièce d’identité du représentant légal (CNIE ou passeport)', autorisation: 'Autorisation du représentant légal', certificat_medical: 'Certificat médical' };

export async function setupSchool(c: Db, clubId: number, userId: number, opts: { start_date: string; season_end?: string | null }) {
  const created: string[] = [];
  let dep = await one(c, `SELECT id FROM departments WHERE club_id=$1 AND name='École de loisirs'`, [clubId]);
  if (!dep) { dep = await one(c, `INSERT INTO departments(club_id,name) VALUES ($1,'École de loisirs') RETURNING id`, [clubId]); created.push('département « École de loisirs »'); }
  // saison couvrant la date de début (juillet → juin) : créée seulement si le club n'en a aucune pour cette date
  if (!(await one(c, 'SELECT id FROM seasons WHERE club_id=$1 AND $2::date BETWEEN start_date AND end_date', [clubId, opts.start_date]))) {
    const y = Number(opts.start_date.slice(0, 4)) - (Number(opts.start_date.slice(5, 7)) >= 7 ? 0 : 1);
    const s = await one(c, `INSERT INTO seasons(club_id,label,start_date,end_date) VALUES ($1,$2,$3,$4) ON CONFLICT (club_id,label) DO NOTHING RETURNING id`, [clubId, `${y}-${y + 1}`, `${y}-07-01`, `${y + 1}-06-30`]);
    if (s) created.push(`saison ${y}-${y + 1}`);
  }
  const catId = async (kind: string, code: string, name: string) => {
    const x = await one(c, 'SELECT id FROM categories WHERE club_id=$1 AND kind=$2 AND code=$3', [clubId, kind, code]);
    if (x) return x.id;
    created.push(`catégorie « ${name} »`);
    return (await one(c, `INSERT INTO categories(club_id,kind,code,name,is_youth,is_operating,sort) VALUES ($1,$2,$3,$4,TRUE,TRUE,90) RETURNING id`, [clubId, kind, code, name])).id;
  };
  for (const [code, name] of EXPENSE_CATEGORIES) await catId('depense', code, name);
  let i = 0;
  for (const f of DEFAULT_FEES) {
    const cid = await catId('recette', f.cat[0], f.cat[1]);
    const ex = await one(c, 'SELECT id FROM school_fee_types WHERE club_id=$1 AND code=$2', [clubId, f.code]);
    if (!ex) { await c.query(`INSERT INTO school_fee_types(club_id,code,label,amount_cents,periodicity,category_id,pass_through,mandatory,sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [clubId, f.code, f.label, f.amount, f.periodicity, cid, f.pass, f.mandatory, i]); created.push(`frais « ${f.label} »`); }
    i++;
  }
  // une catégorie par année de naissance (2014 à 2021), rattachée au département de l'école
  for (let y = 2014; y <= 2021; y++) {
    const name = `École – nés en ${y}`;
    if (!(await one(c, 'SELECT id FROM youth_categories WHERE club_id=$1 AND name=$2', [clubId, name]))) {
      await c.query('INSERT INTO youth_categories(club_id,name,age_min,age_max,department_id) VALUES ($1,$2,$3,$3,$4)', [clubId, name, 2026 - y, dep.id]);
      created.push(`catégorie « ${name} »`);
    }
  }
  let acc = await one(c, `SELECT id FROM bank_accounts WHERE club_id=$1 AND type='caisse' AND active ORDER BY (name ILIKE '%école%') DESC, id LIMIT 1`, [clubId]);
  if (!acc) { acc = await one(c, `INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) VALUES ($1,'Caisse école de loisirs','caisse',$2,0) RETURNING id`, [clubId, opts.start_date]); created.push('compte « Caisse école de loisirs »'); }
  const quarters = [0, 3, 6, 9].map((k) => Number(addMonths(opts.start_date, k).slice(5, 7)));
  if (!(await one(c, 'SELECT 1 FROM school_settings WHERE club_id=$1', [clubId]))) {
    await c.query(`INSERT INTO school_settings(club_id,start_date,schedule,season_months,department_id,account_id,reminder_text,updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [clubId, opts.start_date, JSON.stringify([{ jour: 3, debut: '15:00', fin: '18:00' }, { jour: 6, debut: '09:00', fin: '12:00' }, { jour: 7, debut: '09:00', fin: '12:00' }]),
       quarters, dep.id, acc.id, DEFAULT_REMINDER, userId]);
    created.push('paramètres de l’école');
  }
  return created;
}
export const DEFAULT_REMINDER = 'Bonjour {parent},\nSauf erreur de notre part, un montant de {montant} MAD reste à régler pour {enfants} à l’école de loisirs de {club} ({detail}).\nMerci de passer au secrétariat du club ou de nous contacter. Si le règlement a déjà été effectué, merci de ne pas tenir compte de ce message.\nL’école de loisirs – {club}';

export async function settingsOf(c: Db, clubId: number) {
  const s = await one(c, 'SELECT * FROM school_settings WHERE club_id=$1', [clubId]);
  if (!s) throw new HttpError(409, 'L’école de loisirs n’est pas encore paramétrée : un administrateur doit l’initialiser (École de loisirs > Paramètres).', { code: 'non_initialise' });
  return s;
}

// ------------------------------------------------------------ Échéancier
interface Fee { id: number; code: string; label: string; amount_cents: number; periodicity: string; category_id: number; mandatory: boolean; active: boolean }
/** Échéances d'une inscription, de la date d'inscription à la fin de la saison. Une échéance existante n'est jamais recréée. */
export function plannedCharges(enrolledOn: string, seasonEnd: string, st: { start_date: string | null; monthly_due_day: number; season_months: number[] }, fees: Fee[], withOptional: string[] = []) {
  const out: { fee: Fee; label: string; period_start: string; period_end: string | null; due_date: string }[] = [];
  const start = max(enrolledOn, st.start_date ?? enrolledOn);
  const mfr = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  for (const f of fees.filter((x) => x.active && (x.mandatory || withOptional.includes(x.code)))) {
    if (f.periodicity === 'unique' || f.periodicity === 'saison') out.push({ fee: f, label: f.label, period_start: enrolledOn, period_end: f.periodicity === 'saison' ? seasonEnd : null, due_date: enrolledOn });
    else if (f.periodicity === 'mois') {
      for (let m = monthOf(start); m <= seasonEnd; m = addMonths(m, 1)) {
        const due = ymd(+m.slice(0, 4), +m.slice(5, 7), st.monthly_due_day);
        out.push({ fee: f, label: `${f.label} – ${mfr(m)}`, period_start: m, period_end: endOfMonth(m), due_date: max(due, enrolledOn) });
      }
    } else if (f.periodicity === 'trimestre') {
      // trimestres de la saison : mois de début paramétrés (ex. novembre, février, mai, août)
      const months = (st.season_months?.length ? st.season_months : [Number(start.slice(5, 7))]).map(Number);
      const qs: string[] = [];
      for (let m = monthOf(st.start_date ?? start); m <= seasonEnd; m = addMonths(m, 1)) if (months.includes(Number(m.slice(5, 7)))) qs.push(m);
      qs.forEach((q, k) => {
        const qEnd = qs[k + 1] ? addMonths(qs[k + 1], 0) : addMonths(q, 3);
        const lastDay = new Date(new Date(qEnd + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
        if (lastDay < start) return;                           // trimestre terminé avant l'inscription
        out.push({ fee: f, label: `${f.label} – ${mfr(q)} à ${mfr(lastDay)}`, period_start: q, period_end: lastDay, due_date: max(q, enrolledOn) });
      });
    }
  }
  return out;
}

/** Crée l'échéance et SA recette ; ignore une échéance déjà existante (même inscription, même frais, même période). */
export async function createCharge(c: Db, clubId: number, userId: number, enr: any, ch: { fee: Fee; label: string; period_start: string; period_end: string | null; due_date: string; amount_cents?: number }) {
  const exists = await one(c, 'SELECT id FROM school_charges WHERE enrollment_id=$1 AND fee_type_id=$2 AND period_start=$3', [enr.id, ch.fee.id, ch.period_start]);
  if (exists) return null;
  const st = await settingsOf(c, clubId);
  const amount = ch.amount_cents ?? ch.fee.amount_cents;
  const row = await one(c, `INSERT INTO school_charges(club_id,enrollment_id,fee_type_id,label,period_start,period_end,due_date,amount_cents,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [clubId, enr.id, ch.fee.id, ch.label, ch.period_start, ch.period_end, ch.due_date, amount, userId]);
  const rev = await one(c, `INSERT INTO revenues(club_id,reference,op_date,category_id,department_id,planned_cents,due_cents,due_date,notes,data_origin,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,'ecole',$9) RETURNING id`,
    [clubId, `ECO-${String(row.id).padStart(6, '0')}`, ch.due_date, ch.fee.category_id, st.department_id, amount, ch.due_date, `École de loisirs – ${enr.child_name ?? ''} – ${ch.label}`.slice(0, 500), userId]);
  await c.query('UPDATE school_charges SET revenue_id=$2 WHERE id=$1', [row.id, rev.id]);
  return { ...row, revenue_id: rev.id };
}

/** Recette du club alignée sur l'échéance (montant net, statut). */
export async function syncRevenue(c: Db, chargeId: number) {
  const ch = await one(c, 'SELECT * FROM school_charges WHERE id=$1', [chargeId]);
  if (!ch?.revenue_id) return;
  const net = Number(ch.amount_cents) - Number(ch.discount_cents);
  if (ch.status === 'annulee') await c.query(`UPDATE revenues SET cancelled=TRUE, planned_cents=$2, notes=COALESCE(notes,'') || $3 WHERE id=$1 AND NOT cancelled`, [ch.revenue_id, net, ` [annulée : ${ch.cancel_reason ?? ''}]`]);
  else await c.query(`UPDATE revenues SET planned_cents=$2, due_cents=$3, due_date=$4, op_date=$4 WHERE id=$1`, [ch.revenue_id, net, ch.status === 'facturee' ? net : null, ch.due_date]);
}

/** Facturation automatique des échéances arrivées à date (idempotent). */
export async function billDue(c: Db, clubId: number, asOf = todayCasablanca()) {
  const due = await all(c, `SELECT id FROM school_charges WHERE club_id=$1 AND status='prevue' AND due_date <= $2`, [clubId, asOf]);
  for (const d of due) { await c.query(`UPDATE school_charges SET status='facturee' WHERE id=$1`, [d.id]); await syncRevenue(c, d.id); }
  return due.length;
}

export const chargeBalanceSql = `(SELECT COALESCE(SUM(a.amount_cents),0) FROM school_payment_allocations a JOIN school_payments p ON p.id=a.payment_id WHERE a.charge_id=ch.id AND p.cancelled_at IS NULL)`;

/** Numéro de reçu : PRÉFIXE-AAAA-00001, séquentiel par club et par année, jamais réutilisé (même après annulation). */
/**
 * Remise d'un article à un enfant : une tenue n'est remise qu'une fois par inscription (sauf seconde tenue explicite) et n'est jamais facturée
 * deux fois — elle est rattachée à l'échéance « tenue » existante, sinon une seule échéance est créée. Renvoie l'échéance concernée.
 */
export async function chargeForIssue(c: Db, clubId: number, userId: number, it: { kind: string; sale_price_cents: number | null }, e: any, d: { move_date: string; second?: boolean; bill_second?: boolean }): Promise<number | null> {
  if (it.kind !== 'tenue') return null; let chargeId: number | null = null;
  const prev = (await c.query(`SELECT m.move_date FROM school_stock_moves m JOIN school_items i ON i.id=m.item_id WHERE m.enrollment_id=$1 AND m.type='remise' AND i.kind='tenue'
    AND NOT EXISTS (SELECT 1 FROM school_stock_moves r WHERE r.type='retour' AND r.enrollment_id=m.enrollment_id AND r.item_id=m.item_id AND r.id > m.id)`, [e.id])).rows[0];
  if (prev && !d.second) throw new HttpError(409, `Une tenue a déjà été remise à ${e.child_name ?? 'cet enfant'} le ${String(prev.move_date).split('-').reverse().join('/')} pour cette saison. Cochez « seconde tenue » si c’est voulu.`, { code: 'deja_remise' });
  const fee = (await c.query(`SELECT * FROM school_fee_types WHERE club_id=$1 AND code='tenue'`, [clubId])).rows[0];
  if (fee) {
    const existing = (await c.query('SELECT id, status FROM school_charges WHERE enrollment_id=$1 AND fee_type_id=$2 AND status<>$3 ORDER BY id LIMIT 1', [e.id, fee.id, 'annulee'])).rows[0];
    const create = async (label: string) => (await createCharge(c, clubId, userId, e, { fee, label, period_start: d.move_date, period_end: null, due_date: d.move_date, amount_cents: it.sale_price_cents ?? fee.amount_cents }))?.id ?? null;
    if (!prev && existing) {                       // première tenue : l'échéance existe déjà ; remise = facturation (jamais un nouvel encaissement)
      chargeId = existing.id;
      if (existing.status === 'prevue') { await c.query(`UPDATE school_charges SET status='facturee' WHERE id=$1`, [existing.id]); await syncRevenue(c, existing.id); }
    } else if (!prev) chargeId = await create(fee.label);
    else if (d.bill_second) chargeId = await create(`${fee.label} (seconde tenue)`);
    await billDue(c, clubId);
  }
  return chargeId;
}

export async function nextReceiptNo(c: Db, clubId: number, prefix: string, date: string) {
  const y = date.slice(0, 4); const p = `${prefix}-${y}-`;
  const last = await one(c, `SELECT receipt_no FROM school_payments WHERE club_id=$1 AND receipt_no LIKE $2 ORDER BY receipt_no DESC LIMIT 1`, [clubId, p + '%']);
  const n = last ? Number(String(last.receipt_no).slice(p.length)) + 1 : 1;
  return p + String(n).padStart(5, '0');
}

/** Répartition automatique d'un paiement : échéances facturées les plus anciennes d'abord, puis échéances à venir (paiement d'avance). */
export async function autoAllocate(c: Db, familyId: number, amount: number) {
  const open = await all(c, `SELECT ch.id, ch.status, ch.due_date, ch.amount_cents - ch.discount_cents - ${chargeBalanceSql} rest
    FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id
    WHERE k.family_id=$1 AND ch.status <> 'annulee' ORDER BY (ch.status='facturee') DESC, ch.due_date, ch.id`, [familyId]);
  const out: { charge_id: number; amount_cents: number }[] = []; let left = amount;
  for (const o of open) { const r = Number(o.rest); if (r <= 0 || left <= 0) continue; const a = Math.min(r, left); out.push({ charge_id: o.id, amount_cents: a }); left -= a; }
  if (left > 0) throw new HttpError(400, `Le montant dépasse le total restant dû par la famille (${((amount - left) / 100).toLocaleString('fr-FR')} MAD).`);
  return out;
}
