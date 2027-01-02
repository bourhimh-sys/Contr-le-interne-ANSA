// Distributions internes des trois espaces d'équipement (première équipe, école de loisir, catégories de jeunes), restitutions et pertes.
// Chaque remise est une sortie du registre de stock (type « dotation ») ; seul un article rendu réutilisable y revient, à son coût de sortie.
// Une distribution n'est jamais une vente : ni chiffre d'affaires, ni marge, ni nouvelle dépense (l'achat est déjà compté dans le centre de coût de l'espace).
// École : la remise faite ici ou depuis le module École est la même opération (échéance « tenue » comprise).
import { HttpError, audit } from './http.js';
import { DESTINATIONS, ISSUE_CONDITIONS, ISSUE_KINDS, KIT_SPACES, partOf, SPACE_KINDS, type Space } from './store-core.js';
import { chargeForIssue } from './school.js';
import { all, applyMove, assertPast, forceNote, lockVariants, nextNo, one, syncSchoolItem, variantName, VLABEL, type Ctx, type Db } from './store.js';
import { Where, type Page } from './store-views.js';

export type IssueKind = 'joueur' | 'staff' | 'equipe' | 'categorie' | 'enfant';
export interface IssueIn { kind: IssueKind; player_id?: number | null; team_id?: number | null; youth_category_id?: number | null; enrollment_id?: number | null; name?: string | null; lines: { variant_id: number; qty: number }[] }
/** Une ou plusieurs remises (toute une équipe) dans la même transaction : tout est remis, ou rien. */
export async function createIssues(x: Ctx, d: { date?: string | null; notes?: string | null; reason?: string | null; recipient?: string | null; force_note?: string | null; second?: boolean; bill_second?: boolean; beneficiaries: IssueIn[] }) {
  const date = d.date ?? x.today; assertPast(x, date, 'La date de la remise');
  const list = d.beneficiaries.filter((b) => b.lines.length); if (!list.length) throw new HttpError(400, 'Choisissez au moins un équipement à remettre.');
  const vs = await lockVariants(x, list.flatMap((b) => b.lines.map((l) => l.variant_id))); const need = new Map<number, number>();
  const spaces = new Set([...vs.values()].map((v) => v.destination as Space)); const sold = [...vs.values()].find((v) => !KIT_SPACES.includes(v.destination));
  if (sold) throw new HttpError(409, `« ${variantName(sold)} » appartient au Store des fans : vendez-le, ou transférez-le d’abord vers un espace d’équipement.`);
  if (spaces.size > 1) throw new HttpError(400, 'Une distribution ne porte que sur un seul espace : enregistrez une distribution par espace.');
  const space = [...spaces][0];
  for (const b of list) { if (new Set(b.lines.map((l) => l.variant_id)).size !== b.lines.length) throw new HttpError(400, 'Le même article figure deux fois : regroupez les quantités.'); for (const l of b.lines) need.set(l.variant_id, (need.get(l.variant_id) ?? 0) + l.qty); }
  const force = forceNote(x, d.force_note, [...need].filter(([v, n]) => n > vs.get(v)!.stock_qty).map(([v, n]) => ({ name: variantName(vs.get(v)!), available: Math.max(0, vs.get(v)!.stock_qty), requested: n })));
  const ids: number[] = [];
  for (const b of list) {
    const who = await beneficiary(x, b, space);
    const i = (await one(x.c, 'INSERT INTO store_issues(club_id,number,issue_date,space,kind,player_id,team_id,youth_category_id,enrollment_id,beneficiary,notes,created_by,reason,recipient) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *', [x.clubId, await nextNo(x, 'dotation', date), date, space, b.kind, who.player_id, who.team_id, who.youth_category_id, who.enrollment?.id ?? null, who.name, d.notes?.trim() || null, x.userId, d.reason?.trim() || null, d.recipient?.trim() || null]))!;
    for (const l of b.lines) {
      const v = vs.get(l.variant_id)!; let charge: number | null = null; const item = who.enrollment ? (await one(x.c, 'SELECT * FROM school_items WHERE id=$1', [await syncSchoolItem(x, v, null)]))! : null;
      if (item) charge = await chargeForIssue(x.c as any, x.clubId, x.userId, item, who.enrollment, { move_date: date, second: d.second, bill_second: d.bill_second });
      const mv = await applyMove(x, { variantId: v.id, type: 'dotation', qty: l.qty, date, reason: `Remis à ${who.name}`, doc: { type: 'dotation', id: i.id, ref: i.number }, force });
      // trace dans le module École : inscription, échéance et règle « une tenue par enfant »
      if (item) await x.c.query(`INSERT INTO school_stock_moves(club_id,item_id,move_date,type,quantity,unit_cost_cents,enrollment_id,charge_id,notes,move_id,created_by) VALUES ($1,$2,$3,'remise',$4,$5,$6,$7,$8,$9,$10)`, [x.clubId, item.id, date, -l.qty, Math.round(mv.cost_cents / l.qty), who.enrollment.id, charge, d.notes?.trim() || null, mv.id, x.userId]);
      await x.c.query('INSERT INTO store_issue_lines(issue_id,product_id,variant_id,label,qty,cost_cents,move_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [i.id, v.product_id, v.id, variantName(v), l.qty, mv.cost_cents, mv.id]);
    }
    await audit(x.req, 'dotation', 'store_issues', i.id, null, { numero: i.number, espace: DESTINATIONS[space], beneficiaire: who.name, responsable: d.recipient?.trim() || null, motif: d.reason?.trim() || null, date, articles: b.lines.map((l) => `${l.qty} × ${variantName(vs.get(l.variant_id)!)}`) }, force, x.c as any);
    ids.push(i.id);
  }
  return ids;
}
interface Who { name: string; player_id: number | null; team_id: number | null; youth_category_id: number | null; enrollment?: any }
async function beneficiary(x: Ctx, b: IssueIn, space: Space): Promise<Who> {
  if (!SPACE_KINDS[space].includes(b.kind)) throw new HttpError(400, `L’espace « ${DESTINATIONS[space]} » ne distribue pas à ce type de bénéficiaire (${ISSUE_KINDS[b.kind].toLowerCase()}).`);
  if (b.kind === 'joueur') {
    const p = b.player_id ? await one(x.c, 'SELECT id, full_name, team_id, youth_category_id FROM players WHERE id=$1 AND club_id=$2', [b.player_id, x.clubId]) : null;
    if (!p) throw new HttpError(400, 'Choisissez un joueur de l’effectif.'); return { name: p.full_name, player_id: p.id, team_id: p.team_id, youth_category_id: p.youth_category_id };
  }
  if (b.kind === 'enfant') {
    const e = b.enrollment_id ? await one(x.c, `SELECT e.*, k.last_name || ' ' || k.first_name child_name FROM school_enrollments e JOIN school_children k ON k.id=e.child_id WHERE e.id=$1 AND e.club_id=$2`, [b.enrollment_id, x.clubId]) : null;
    if (!e) throw new HttpError(400, 'Choisissez un participant inscrit à l’école.'); return { name: e.child_name, player_id: null, team_id: null, youth_category_id: e.youth_category_id, enrollment: e };
  }
  const t = b.team_id ? await one(x.c, 'SELECT id, name FROM teams WHERE id=$1 AND club_id=$2', [b.team_id, x.clubId]) : null; if (b.team_id && !t) throw new HttpError(400, 'Équipe inconnue.');
  const y = b.youth_category_id ? await one(x.c, 'SELECT id, name FROM youth_categories WHERE id=$1 AND club_id=$2', [b.youth_category_id, x.clubId]) : null; if (b.youth_category_id && !y) throw new HttpError(400, 'Catégorie inconnue.');
  if (b.kind === 'categorie' && !y) throw new HttpError(400, 'Choisissez la catégorie de jeunes.');
  const name = (b.kind === 'categorie' ? y!.name : b.name?.trim().replace(/\s+/g, ' ')) || (b.kind === 'equipe' ? t?.name : ''); if (!name || name.length < 2) throw new HttpError(400, b.kind === 'staff' ? 'Indiquez le nom du membre du staff.' : 'Choisissez une équipe ou indiquez son nom.');
  return { name, player_id: null, team_id: t?.id ?? null, youth_category_id: y?.id ?? null };
}
/** Accusé de réception : nom de la personne qui reçoit, signature à l'écran ou bon signé si disponible. */
export async function confirmIssue(x: Ctx, id: any, d: { name?: string | null; signature_id?: number | null }) {
  const i = await one(x.c, 'SELECT * FROM store_issues WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]); if (!i) throw new HttpError(404, 'Distribution introuvable.'); if (i.status === 'annulee') throw new HttpError(409, CANCELLED); if (i.confirmed_at) throw new HttpError(409, 'La réception est déjà confirmée.');
  const name = d.name?.trim() || i.recipient || i.beneficiary; await x.c.query('UPDATE store_issues SET confirmed_at=now(), confirmed_by=$2, confirm_name=$3, signature_id=$4 WHERE id=$1', [i.id, x.userId, name, d.signature_id ?? null]);
  await audit(x.req, 'confirmation', 'store_issues', i.id, { numero: i.number }, { recu_par: name, signature: !!d.signature_id }, null, x.c as any);
}
export async function returnIssue(x: Ctx, id: any, d: { date?: string | null; note?: string | null; lines: { line_id: number; qty: number; condition: 'reutilisable' | 'hors_usage' | 'perdu' }[] }) {
  const i = await one(x.c, 'SELECT * FROM store_issues WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]); if (!i) throw new HttpError(404, 'Remise introuvable.'); if (i.status === 'annulee') throw new HttpError(409, CANCELLED);
  const date = d.date ?? x.today; assertPast(x, date, 'La date de restitution'); if (date < i.issue_date) throw new HttpError(400, 'La restitution ne peut pas précéder la remise.');
  const lines = await all(x.c, 'SELECT l.*, COALESCE((SELECT SUM(qty) FROM store_issue_returns WHERE line_id=l.id),0)::int done FROM store_issue_lines l WHERE l.issue_id=$1', [i.id]); const log: string[] = [];
  for (const r of d.lines) {
    const l = lines.find((y) => y.id === r.line_id); if (!l) throw new HttpError(400, 'Cet équipement ne figure pas sur la remise.');
    if (r.qty > l.qty - l.done) throw new HttpError(409, `« ${l.label} » : ${l.qty - l.done} encore détenu(s).`);
    let move: number | null = null;
    if (r.condition === 'reutilisable') move = (await applyMove(x, { variantId: l.variant_id, type: 'retour_dotation', qty: r.qty, cost: partOf(l.cost_cents, l.done, r.qty, l.qty), date, reason: `Rendu par ${i.beneficiary}`, doc: { type: 'dotation', id: i.id, ref: i.number } })).id;
    if (move && i.enrollment_id) await x.c.query(`INSERT INTO school_stock_moves(club_id,item_id,move_date,type,quantity,unit_cost_cents,enrollment_id,notes,move_id,created_by) SELECT $1,s.id,$3,'retour',$4,s.unit_cost_cents,$5,$6,$7,$8 FROM school_items s WHERE s.variant_id=$2`, [x.clubId, l.variant_id, date, r.qty, i.enrollment_id, d.note?.trim() || null, move, x.userId]);
    await x.c.query('INSERT INTO store_issue_returns(line_id,returned_on,qty,condition,note,move_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [l.id, date, r.qty, r.condition, d.note?.trim() || null, move, x.userId]);
    l.done += r.qty; log.push(`${r.qty} × ${l.label} : ${ISSUE_CONDITIONS[r.condition]}`);
  }
  await audit(x.req, 'restitution', 'store_issues', i.id, { numero: i.number, beneficiaire: i.beneficiary }, { date, articles: log }, d.note ?? null, x.c as any);
}

const CANCELLED = 'Cette distribution est annulée.';
/** Une distribution se corrige ou s'annule tant que rien n'a été rendu. Celles des participants de l'école portent une échéance : elles se reprennent par une restitution. */
export const issueFixable = (i: { status: string; kind: string; enrollment_id: number | null; returned: number }) => i.status === 'validee' && i.kind !== 'enfant' && !i.enrollment_id && !i.returned;
/** Annulation : chaque article revient en stock à son coût de sortie, par un mouvement inverse à la même date. */
export async function cancelIssue(x: Ctx, id: any, reason: string) {
  const i = await one(x.c, 'SELECT * FROM store_issues WHERE id=$1 AND club_id=$2 FOR UPDATE', [id, x.clubId]); if (!i) throw new HttpError(404, 'Distribution introuvable.'); if (i.status === 'annulee') throw new HttpError(409, CANCELLED);
  const lines = await all(x.c, 'SELECT l.*, EXISTS (SELECT 1 FROM store_issue_returns WHERE line_id=l.id) back FROM store_issue_lines l WHERE l.issue_id=$1 ORDER BY l.id', [i.id]);
  if (lines.some((l) => l.back)) throw new HttpError(409, 'Des équipements de cette distribution ont déjà été rendus ou déclarés perdus : enregistrez une restitution pour les autres.');
  if (i.kind === 'enfant' || i.enrollment_id) throw new HttpError(409, 'Cette remise à un participant de l’école est liée à son inscription : enregistrez une restitution.');
  for (const l of lines) await applyMove(x, { variantId: l.variant_id, type: 'retour_dotation', qty: l.qty, cost: l.cost_cents, date: i.issue_date, reason: `Annulation de la distribution ${i.number} : ${reason}`, doc: { type: 'dotation', id: i.id, ref: i.number } });
  await x.c.query(`UPDATE store_issues SET status='annulee', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 WHERE id=$1`, [i.id, x.userId, reason]);
  await audit(x.req, 'annulation', 'store_issues', i.id, { numero: i.number, statut: 'validee' }, { statut: 'annulee' }, reason, x.c as any); return i;
}

// ------------------------------------------------------------ Lectures
const ISSUE_SQL = `SELECT i.id, i.number, i.issue_date, i.space, i.kind, i.player_id, i.team_id, i.youth_category_id, i.enrollment_id, (CASE WHEN i.space='premiere' THEN COALESCE(t.name, yc.name) ELSE COALESCE(yc.name, t.name) END) team, i.confirmed_at, i.confirm_name, i.signature_id, i.beneficiary, i.recipient, i.reason, i.status, i.cancel_reason, i.notes, u.full_name created_by_name, l.units::int units, l.cost::bigint cost_cents, l.items, l.back::int returned, l.lost::int lost, (CASE WHEN i.status='annulee' THEN 0 ELSE l.units-l.back END)::int held
  FROM store_issues i LEFT JOIN teams t ON t.id=i.team_id LEFT JOIN youth_categories yc ON yc.id=i.youth_category_id LEFT JOIN users u ON u.id=i.created_by
  JOIN LATERAL (SELECT SUM(y.qty) units, SUM(y.cost_cents) AS cost, string_agg(y.qty || ' × ' || y.label, ', ' ORDER BY y.id) items, SUM(COALESCE(r.n,0)) back, SUM(COALESCE(r.lost,0)) lost
    FROM store_issue_lines y LEFT JOIN LATERAL (SELECT SUM(qty) n, SUM(qty) FILTER (WHERE condition='perdu') lost FROM store_issue_returns WHERE line_id=y.id) r ON TRUE WHERE y.issue_id=i.id) l ON TRUE`;
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
export async function issueList(db: Db, clubId: number, f: { q?: string; team_id?: number; held?: boolean; from?: string; to?: string; space?: string; youth_category_id?: number; player_id?: number; enrollment_id?: number }, page: Page) {
  const w = new Where([clubId]); w.add((n) => `i.team_id=${n}`, f.team_id).add((n) => `i.issue_date>=${n}`, f.from).add((n) => `i.issue_date<=${n}`, f.to).add((n) => `i.space=${n}`, f.space).add((n) => `i.youth_category_id=${n}`, f.youth_category_id).add((n) => `i.player_id=${n}`, f.player_id).add((n) => `i.enrollment_id=${n}`, f.enrollment_id); if (f.held) w.raw("l.units>l.back AND i.status<>'annulee'");
  if (f.q?.trim()) w.add((n) => `(i.number ILIKE ${n} OR i.beneficiary ILIKE ${n} OR i.recipient ILIKE ${n} OR i.reason ILIKE ${n} OR l.items ILIKE ${n})`, like(f.q.trim()));
  const rows = await all(db, `${ISSUE_SQL.replace('SELECT i.id,', 'SELECT COUNT(*) OVER ()::int full_count, i.id,')} WHERE i.club_id=$1${w.sql} ORDER BY i.issue_date DESC, i.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`, w.p);
  return { total: rows[0]?.full_count ?? 0, rows: rows.map(({ full_count, ...r }) => ({ ...r, kind_label: ISSUE_KINDS[r.kind], space_label: DESTINATIONS[r.space as Space] })) };
}
export async function issueDetail(db: Db, clubId: number, id: any) {
  const i = await one(db, `${ISSUE_SQL} WHERE i.club_id=$1 AND i.id=$2`, [clubId, id]); if (!i) throw new HttpError(404, 'Remise introuvable.');
  const lines = await all(db, `SELECT l.id, l.variant_id, l.product_id, p.sku, l.label, l.qty, l.cost_cents, m.number move_number, COALESCE(r.n,0)::int returned, (l.qty-COALESCE(r.n,0))::int held FROM store_issue_lines l JOIN store_products p ON p.id=l.product_id JOIN store_moves m ON m.id=l.move_id LEFT JOIN LATERAL (SELECT SUM(qty) n FROM store_issue_returns WHERE line_id=l.id) r ON TRUE WHERE l.issue_id=$1 ORDER BY l.id`, [i.id]);
  const returns = (await all(db, `SELECT r.id, l.label, r.returned_on, r.qty, r.condition, r.note, u.full_name created_by_name, m.number move_number FROM store_issue_returns r JOIN store_issue_lines l ON l.id=r.line_id LEFT JOIN users u ON u.id=r.created_by LEFT JOIN store_moves m ON m.id=r.move_id WHERE l.issue_id=$1 ORDER BY r.id`, [i.id])).map((r) => ({ ...r, condition_label: ISSUE_CONDITIONS[r.condition] }));
  return { ...i, kind_label: ISSUE_KINDS[i.kind], space_label: DESTINATIONS[i.space as Space], lines, returns };
}
/** Qui détient quoi : équipements remis et non rendus, par bénéficiaire. Un joueur renommé reste une seule personne. */
export async function holders(db: Db, clubId: number, f: { team_id?: number; q?: string; player_id?: number; space?: string; youth_category_id?: number } = {}) {
  const w = new Where([clubId]); w.add((n) => `i.space=${n}`, f.space).add((n) => `COALESCE(j.youth_category_id, i.youth_category_id)=${n}`, f.youth_category_id).add((n) => `COALESCE(j.team_id, i.team_id)=${n}`, f.team_id).add((n) => `i.player_id=${n}`, f.player_id); if (f.q?.trim()) w.add((n) => `(COALESCE(j.full_name, i.beneficiary) ILIKE ${n} OR l.label ILIKE ${n})`, like(f.q.trim()));
  const rows = await all(db, `SELECT i.space, i.kind, i.player_id, i.enrollment_id, COALESCE(j.full_name, i.beneficiary) beneficiary, (CASE WHEN i.space='premiere' THEN COALESCE(t.name, yc.name) ELSE COALESCE(yc.name, t.name) END) team, (j.id IS NOT NULL AND NOT j.active) inactive, l.id line_id, i.id issue_id, i.number, i.issue_date, l.product_id, l.variant_id, l.label, z.label size, (l.qty-COALESCE(r.n,0))::int held, COALESCE(r.lost,0)::int lost, l.qty, l.cost_cents
    FROM store_issue_lines l JOIN store_issues i ON i.id=l.issue_id JOIN store_variants v ON v.id=l.variant_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN players j ON j.id=i.player_id LEFT JOIN teams t ON t.id=COALESCE(j.team_id, i.team_id) LEFT JOIN youth_categories yc ON yc.id=COALESCE(j.youth_category_id, i.youth_category_id)
    LEFT JOIN LATERAL (SELECT SUM(qty) n, SUM(qty) FILTER (WHERE condition='perdu') lost FROM store_issue_returns WHERE line_id=l.id) r ON TRUE WHERE i.club_id=$1 AND i.status<>'annulee'${w.sql} ORDER BY i.issue_date, l.id`, w.p);
  const map = new Map<string, any>();
  for (const r of rows) {
    const key = r.player_id ? `j${r.player_id}` : r.enrollment_id ? `e${r.enrollment_id}` : `${r.kind}|${r.beneficiary.toLowerCase()}`; const h = map.get(key) ?? { key, kind: r.kind, kind_label: ISSUE_KINDS[r.kind], player_id: r.player_id, enrollment_id: r.enrollment_id, spaces: [] as string[], beneficiary: r.beneficiary, team: r.team, inactive: r.inactive, units: 0, lost: 0, cost_cents: 0, last_date: null, items: [] };
    if (!h.spaces.includes(r.space)) h.spaces.push(r.space); h.units += r.held; h.lost += r.lost; h.last_date = r.issue_date; h.cost_cents += Math.round((r.cost_cents * r.held) / r.qty);
    if (r.held > 0) h.items.push({ line_id: r.line_id, issue_id: r.issue_id, number: r.number, issue_date: r.issue_date, product_id: r.product_id, variant_id: r.variant_id, label: r.label, size: r.size, held: r.held });
    map.set(key, h);
  }
  return [...map.values()].filter((h) => h.units > 0 || h.lost > 0).sort((a, b) => a.beneficiary.localeCompare(b.beneficiary, 'fr'));
}
/** Effectif à équiper : joueurs actifs d'une équipe ou d'une catégorie de jeunes, avec ce qu'ils détiennent déjà. */
export async function squad(db: Db, clubId: number, f: { space?: string; team_id?: number; youth_category_id?: number }) {
  if (f.space === 'ecole') {   // participants inscrits de l'école
    const w = new Where([clubId]); w.add((n) => `e.youth_category_id=${n}`, f.youth_category_id);
    const kids = await all(db, `SELECT e.id, k.last_name || ' ' || k.first_name full_name, y.name youth_category FROM school_enrollments e JOIN school_children k ON k.id=e.child_id LEFT JOIN youth_categories y ON y.id=e.youth_category_id WHERE e.club_id=$1 AND e.status<>'termine'${w.sql} ORDER BY 2, e.id`, w.p);
    const by = new Map((await holders(db, clubId, { space: 'ecole' })).filter((h) => h.enrollment_id).map((h) => [h.enrollment_id, h.items]));
    return kids.map((p) => ({ ...p, team: null, held: (by.get(p.id) ?? []).map((i: any) => ({ product_id: i.product_id, variant_id: i.variant_id, label: i.label, size: i.size, held: i.held })) }));
  }
  const w = new Where([clubId]); w.add((n) => `p.team_id=${n}`, f.team_id).add((n) => `p.youth_category_id=${n}`, f.youth_category_id);
  // première équipe : effectif senior et jeunes surclassés ; jeunes : catégories de formation, sans les enfants de l'école
  if (f.space === 'premiere') w.raw('(t.is_first_team OR p.youth_category_id IS NULL)');
  if (f.space === 'jeunes') w.raw('p.youth_category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM school_settings s WHERE s.club_id=p.club_id AND s.department_id=y.department_id)');
  const rows = await all(db, `SELECT p.id, p.full_name, p.position, t.name team, y.name youth_category FROM players p LEFT JOIN teams t ON t.id=p.team_id LEFT JOIN youth_categories y ON y.id=p.youth_category_id WHERE p.club_id=$1 AND p.active${w.sql} ORDER BY p.full_name`, w.p);
  const by = new Map((await holders(db, clubId)).filter((h) => h.player_id).map((h) => [h.player_id, h.items]));
  return rows.map((p) => ({ ...p, held: (by.get(p.id) ?? []).map((i: any) => ({ product_id: i.product_id, variant_id: i.variant_id, label: i.label, size: i.size, held: i.held })) }));
}
/** Remises de la période, pour le rapport. */
export const issueLines = (db: Db, clubId: number, from: string, to: string) => all(db, `SELECT i.number, i.issue_date, i.space, i.beneficiary, i.kind, t.name team, p.sku, p.name, ${VLABEL} variant_label, l.label, l.qty, l.cost_cents, COALESCE(r.ok,0)::int reused, COALESCE(r.worn,0)::int worn, COALESCE(r.lost,0)::int lost
  FROM store_issue_lines l JOIN store_issues i ON i.id=l.issue_id JOIN store_products p ON p.id=l.product_id JOIN store_variants v ON v.id=l.variant_id LEFT JOIN store_sizes z ON z.id=v.size_id LEFT JOIN teams t ON t.id=i.team_id
  LEFT JOIN LATERAL (SELECT SUM(qty) FILTER (WHERE condition='reutilisable') ok, SUM(qty) FILTER (WHERE condition='hors_usage') worn, SUM(qty) FILTER (WHERE condition='perdu') lost FROM store_issue_returns WHERE line_id=l.id) r ON TRUE
  WHERE i.club_id=$1 AND i.status<>'annulee' AND i.issue_date BETWEEN $2 AND $3 ORDER BY i.issue_date, i.id, l.id`, [clubId, from, to]);
