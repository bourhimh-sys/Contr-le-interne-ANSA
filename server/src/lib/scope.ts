// Limitation de l'accès d'un utilisateur à un ou plusieurs départements (ex. Formation, Équipe première, Féminines).
//
// Un utilisateur « limité » ne voit et ne modifie que les données rattachées à ses départements :
//  - finances : recettes et dépenses (et leurs encaissements / paiements) dont le département est le sien ; budget et indicateurs
//    calculés sur son département ;
//  - sport : équipes rattachées à ses départements, et leurs compétitions, matchs, joueurs, feuilles de match ;
//  - formation : catégories de jeunes rattachées à ses départements, et leurs séances, présences, évaluations, mouvements.
// Les fonctions qui portent sur tout le club (trésorerie, contrats, imports de relevés, alertes, paramètres, utilisateurs,
// journal d'audit, corbeille) lui sont fermées, même si un droit correspondant lui a été donné.
// Le contrôle est fait par le serveur à chaque requête ; l'interface ne fait qu'en refléter le résultat.
import type { Request, RequestHandler } from 'express';
import { q, pool } from '../db/index.js';
import { HttpError } from './http.js';

type Db = { query: (sql: string, p?: any[]) => Promise<{ rows: any[] }> };
export interface DeptScope { deps: number[]; teams: number[]; cats: number[] }

/** null : accès à tous les départements. */
export async function scopeOf(req: Request, db: Db = pool): Promise<DeptScope | null> {
  const u = req.user; if (!u?.departments) return null;
  const cached = (req as any)._scope as DeptScope | undefined; if (cached) return cached;
  const teams = (await db.query('SELECT id FROM teams WHERE club_id=$1 AND department_id = ANY($2::int[])', [u.club_id, u.departments])).rows.map((r) => r.id);
  const cats = (await db.query('SELECT id FROM youth_categories WHERE club_id=$1 AND department_id = ANY($2::int[])', [u.club_id, u.departments])).rows.map((r) => r.id);
  const s = { deps: u.departments, teams, cats };
  (req as any)._scope = s;
  return s;
}
export const isRestricted = (req: Request) => !!req.user?.departments;

/** Ajoute « AND col = ANY($n) » aux paramètres si l'utilisateur est limité. */
export function inList(col: string, list: number[] | null | undefined, params: any[]): string {
  if (!list) return '';
  params.push(list); return ` AND ${col} = ANY($${params.length}::int[])`;
}
/** Joueur visible : de l'une de ses équipes ou de l'une de ses catégories de jeunes. */
export function playerCond(alias: string, s: DeptScope | null, params: any[]): string {
  if (!s) return '';
  params.push(s.teams); const a = params.length; params.push(s.cats); const b = params.length;
  return ` AND (${alias}.team_id = ANY($${a}::int[]) OR ${alias}.youth_category_id = ANY($${b}::int[]))`;
}

const deny = (what: string) => new HttpError(403, `Accès limité à votre département : ${what}.`);
export async function assertDepartment(req: Request, depId: number | null | undefined, what = 'choisissez l’un de vos départements', db?: Db) {
  const s = await scopeOf(req, db); if (!s) return;
  if (depId == null || !s.deps.includes(Number(depId))) throw deny(what);
}
export async function assertTeam(req: Request, teamId: number | null | undefined, db?: Db) {
  const s = await scopeOf(req, db); if (!s) return;
  if (teamId == null || !s.teams.includes(Number(teamId))) throw deny('cette équipe ne relève pas de votre département');
}
export async function assertCategory(req: Request, catId: number | null | undefined, db?: Db) {
  const s = await scopeOf(req, db); if (!s) return;
  if (catId == null || !s.cats.includes(Number(catId))) throw deny('cette catégorie de jeunes ne relève pas de votre département');
}
export async function assertPlayer(req: Request, p: { team_id?: number | null; youth_category_id?: number | null } | null | undefined, db?: Db) {
  const s = await scopeOf(req, db); if (!s || !p) return;
  if (!((p.team_id != null && s.teams.includes(p.team_id)) || (p.youth_category_id != null && s.cats.includes(p.youth_category_id)))) throw deny('ce joueur ne relève pas de votre département');
}
export async function assertPlayerId(req: Request, playerId: number, db: Db = pool) {
  if (!isRestricted(req)) return;
  const p = (await db.query('SELECT team_id, youth_category_id FROM players WHERE id=$1', [playerId])).rows[0];
  await assertPlayer(req, p ?? {}, db);
}
export async function assertMatchId(req: Request, matchId: number, db: Db = pool) {
  if (!isRestricted(req)) return;
  const m = (await db.query('SELECT c.team_id FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE m.id=$1', [matchId])).rows[0];
  await assertTeam(req, m?.team_id ?? null, db);
}

/** Fonctions portant sur l'ensemble du club : fermées aux utilisateurs limités à un département. */
const CLUB_WIDE: { re: RegExp; methods?: string[]; what: string }[] = [
  { re: /^\/(accounts|restrictions|treasury|movements|reconciliation)(\/|$)/, what: 'la trésorerie concerne tout le club' },
  { re: /^\/contracts(\/|$)/, what: 'les contrats concernent tout le club' },
  { re: /^\/(expenses\/\d+\/payments|revenues\/\d+\/receipts|payments|receipts)(\/|$)/, methods: ['POST', 'PUT', 'DELETE'], what: 'les paiements et encaissements touchent la trésorerie du club' },
  { re: /^\/(imports|category-mappings)(\/|$)/, what: 'l’import de relevés concerne tout le club' },
  { re: /^\/(alerts|alert-rules)(\/|$)/, what: 'les alertes portent sur tout le club' },
  { re: /^\/(budgets|budget-versions)(\/|$)/, methods: ['POST', 'PUT', 'DELETE'], what: 'la préparation du budget concerne tout le club' },
  { re: /^\/kpi-targets(\/|$)/, methods: ['POST', 'PUT', 'DELETE'], what: 'les objectifs portent sur tout le club' },
  { re: /^\/(audit|corbeille)(\/|$)/, what: 'réservé aux utilisateurs non limités' },
  { re: /^\/(club|periods|seasons|categories|third-parties)(\/|$)/, methods: ['POST', 'PUT', 'DELETE'], what: 'paramètres du club' },
  { re: /^\/departments(\/|$)/, methods: ['POST', 'PUT', 'DELETE'], what: 'paramètres du club' },
];
export const scopeGuard: RequestHandler = (req, _res, next) => {
  if (!req.user?.departments) return next();
  const path = req.path.replace(/^\/api/, '');
  for (const r of CLUB_WIDE) if (r.re.test(path) && (!r.methods || r.methods.includes(req.method))) return next(deny(r.what));
  next();
};

/** Ligne d'une table de données : appartient-elle au périmètre de l'utilisateur ? (utilisé par la suppression et la corbeille) */
export async function assertRowScope(req: Request, table: string, row: any, db: Db = pool) {
  if (!isRestricted(req)) return;
  const one = async (sql: string, p: any[]) => (await db.query(sql, p)).rows[0];
  switch (table) {
    case 'expenses': case 'revenues': case 'reports': return assertDepartment(req, row.department_id, 'cet élément ne relève pas de votre département', db);
    case 'expense_payments': return assertDepartment(req, (await one('SELECT department_id FROM expenses WHERE id=$1', [row.expense_id]))?.department_id, 'cet élément ne relève pas de votre département', db);
    case 'revenue_receipts': return assertDepartment(req, (await one('SELECT department_id FROM revenues WHERE id=$1', [row.revenue_id]))?.department_id, 'cet élément ne relève pas de votre département', db);
    case 'teams': case 'youth_categories': return assertDepartment(req, row.department_id, 'cet élément ne relève pas de votre département', db);
    case 'competitions': return assertTeam(req, row.team_id, db);
    case 'matches': return assertMatchId(req, row.id, db);
    case 'players': return assertPlayer(req, row, db);
    case 'availability': case 'evaluations': case 'player_moves': return assertPlayerId(req, row.player_id, db);
    case 'training_sessions': return assertCategory(req, row.youth_category_id, db);
    case 'match_sheet_imports': return assertTeam(req, row.draft?.team_id ?? null, db);
    case 'budgets': case 'bank_movements': case 'bank_accounts': case 'contracts': case 'third_parties': case 'import_batches': case 'category_mappings':
    case 'seasons': case 'departments': case 'categories': case 'kpi_targets': case 'alert_rules': case 'alerts':
      throw deny('cet élément concerne tout le club');
    default: return;
  }
}

/** Départements visibles (sélecteurs). */
export async function visibleDepartments(req: Request) {
  const s = await scopeOf(req);
  return q('SELECT * FROM departments WHERE club_id=$1' + (s ? ' AND id = ANY($2::int[])' : '') + ' ORDER BY name', s ? [req.user!.club_id, s.deps] : [req.user!.club_id]);
}

/** Indicateurs calculés sur tout le club (trésorerie, formation, gouvernance) : masqués pour un accès limité à un département. */
export const CLUB_WIDE_KPI = (code: string, family: string) => code === 'F1' || family === 'formation' || family === 'gouvernance';
export function maskBoard<T extends { items: any[] }>(board: T): T {
  const msg = 'Indicateur calculé sur l’ensemble du club : non disponible avec un accès limité à un département.';
  const m = (r: any) => ({ ...r, status: 'non_disponible', value: null, display: null, reason: msg, reserves: [], details: undefined });
  return { ...board, items: board.items.map((i) => (CLUB_WIDE_KPI(i.definition.code, i.definition.family) ? { ...i, mensuel: m(i.mensuel), cumul: m(i.cumul), variance: null } : i)), youth: null } as T;
}
/** Département et équipe imposés à un utilisateur limité (premier de ses départements / équipes si rien n'est demandé). */
export async function forcedScope(req: Request, depQuery: any, teamQuery: any) {
  const s = await scopeOf(req);
  let departmentId = depQuery ? Number(depQuery) : null; let teamId = teamQuery ? Number(teamQuery) : null;
  if (s) {
    if (departmentId == null) departmentId = s.deps[0];
    if (!s.deps.includes(departmentId)) throw deny('ce département ne vous est pas ouvert');
    if (teamId == null) teamId = s.teams[0] ?? -1;
    else if (!s.teams.includes(teamId)) throw deny('cette équipe ne relève pas de votre département');
  }
  return { departmentId, teamId, restricted: !!s };
}
