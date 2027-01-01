import type { Request, Response, NextFunction, RequestHandler } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ZodError, ZodSchema } from 'zod';
import { one, q, pool, Q } from '../db/index.js';
import { effectivePermissions, Permission, Role } from './permissions.js';

export interface AuthUser {
  id: number; club_id: number; email: string; full_name: string; role: Role;
  /** droits effectifs (rôle ou liste personnalisée) */
  perms: Permission[];
  /** départements auxquels l'accès est limité ; null = tous les départements */
  departments: number[] | null;
  access_until?: string | null;
}
declare global { namespace Express { interface Request { user?: AuthUser } } }

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: any) { super(message); }
}

export const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<any>): RequestHandler =>
  (req, res, next) => { fn(req, res, next).catch(next); };

export function parse<T>(schema: ZodSchema<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, 'Données invalides', formatZod(r.error));
  return r.data;
}
function formatZod(e: ZodError) {
  return e.issues.map((i) => ({ champ: i.path.join('.'), message: i.message }));
}

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err?.code === '23505') return res.status(409).json({ error: 'Doublon : un enregistrement identique existe déjà.', details: err.detail });
  if (err?.code === '23503') return res.status(409).json({ error: 'Opération impossible : cet élément est lié à d\'autres données.', details: err.detail });
  if (err?.code === '23514') return res.status(400).json({ error: 'Valeur refusée par une règle de contrôle.', details: err.constraint });
  console.error(err);
  res.status(500).json({ error: 'Erreur interne du serveur.' });
}

// ------------------------------------------------------------ Sessions
export const SESSION_COOKIE = 'cdg_session';
const SESSION_HOURS = Number(process.env.SESSION_HOURS || 12);
const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export async function hashPassword(pw: string) { return bcrypt.hash(pw, 12); }
export async function checkPassword(pw: string, hash: string) { return bcrypt.compare(pw, hash); }

export async function createSession(userId: number, ip?: string) {
  const token = crypto.randomBytes(32).toString('hex');
  await q(`INSERT INTO sessions(token_hash,user_id,expires_at,ip) VALUES ($1,$2, now() + ($3 || ' hours')::interval, $4)`, [hashToken(token), userId, String(SESSION_HOURS), ip ?? null]);
  return token;
}
export async function destroySession(token?: string) {
  if (token) await q('DELETE FROM sessions WHERE token_hash=$1', [hashToken(token)]);
}

export const authenticate = ah(async (req, _res, next) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) {
    const u = await one<any>(
      `SELECT u.id,u.club_id,u.email,u.full_name,u.role,u.permissions,u.department_ids,u.access_until FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active AND u.deleted_at IS NULL AND (u.access_until IS NULL OR u.access_until >= (now() AT TIME ZONE 'Africa/Casablanca')::date)`, [hashToken(token)]);
    if (u) req.user = toAuthUser(u);
  }
  next();
});

export function toAuthUser(u: any): AuthUser {
  const deps = Array.isArray(u.department_ids) && u.department_ids.length ? u.department_ids.map(Number) : null;
  return { id: u.id, club_id: u.club_id, email: u.email, full_name: u.full_name, role: u.role, perms: effectivePermissions(u.role, u.permissions), departments: u.role === 'admin' ? null : deps, access_until: u.access_until ?? null };
}

export function requireAuth(req: Request) {
  if (!req.user) throw new HttpError(401, 'Authentification requise.');
  return req.user;
}

export const requirePerm = (...perms: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Authentification requise.'));
  if (!perms.every((p) => req.user!.perms.includes(p))) return next(new HttpError(403, 'Accès refusé : vos droits ne permettent pas cette opération.'));
  next();
};
export function userCan(req: Request, p: Permission) { return !!req.user && req.user.perms.includes(p); }

// ------------------------------------------------------------ Journal d'audit
export async function audit(req: Request, action: string, entity: string, entityId: any, before: any, after: any, reason?: string | null, db: Q = pool) {
  await q(`INSERT INTO audit_log(club_id,user_id,user_label,action,entity,entity_id,before,after,reason,ip) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [req.user?.club_id ?? null, req.user?.id ?? null, req.user ? `${req.user.full_name} (${req.user.role})` : null, action, entity,
     entityId == null ? null : String(entityId), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, reason ?? null, req.ip ?? null], db);
}

// ------------------------------------------------------------ Contrôle des périodes clôturées
export async function assertPeriodOpen(clubId: number, date: string | null | undefined, db: Q = pool) {
  if (!date) return;
  const p = await one<{ status: string }>(`SELECT status FROM periods WHERE club_id=$1 AND month=date_trunc('month',$2::date)::date`, [clubId, date], db);
  if (p?.status === 'cloturee') throw new HttpError(423, `La période ${date.slice(5, 7)}/${date.slice(0, 4)} est clôturée : aucune modification n'est possible sans réouverture.`);
}

// Données validées : modification réservée aux détenteurs de 'validated.edit' avec motif obligatoire
export function assertCanEditValidated(req: Request, row: { validated_at?: any }, reason?: string | null) {
  if (!row.validated_at) return;
  if (!userCan(req, 'validated.edit')) throw new HttpError(403, 'Opération validée : modification réservée à un utilisateur habilité.');
  if (!reason || reason.trim().length < 5) throw new HttpError(400, 'Motif obligatoire (5 caractères minimum) pour modifier une opération validée.');
}
