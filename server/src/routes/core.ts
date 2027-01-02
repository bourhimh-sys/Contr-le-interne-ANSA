import { canOpenAttachment } from '../lib/attachment-access.js';
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import rateLimit from 'express-rate-limit';
import { q, one, tx } from '../db/index.js';
import {
  ah, parse, requirePerm, audit, HttpError, createSession, destroySession, SESSION_COOKIE, checkPassword, hashPassword, requireAuth, userCan, toAuthUser,
} from '../lib/http.js';
import { ROLE_LABELS, ROLE_PERMISSIONS, PERMISSIONS, ADMIN_ONLY, Role } from '../lib/permissions.js';
import { crud, zDate, opt, zText, zId } from '../lib/crud.js';
import { monthStart } from '../lib/kpi-core.js';
import { UPLOAD_DIR } from '../lib/storage.js';
import { scopeOf, inList } from '../lib/scope.js';
import { officialLogo, OFFICIAL_LOGO_SHA256 } from '../lib/official-logo.js';

export const core = Router();
const ROLES = Object.keys(ROLE_LABELS) as [Role, ...Role[]];
const zPassword = z.string().min(10, 'Mot de passe : 10 caractères minimum').regex(/[A-Za-z]/, 'Le mot de passe doit contenir une lettre').regex(/\d/, 'Le mot de passe doit contenir un chiffre');

// ------------------------------------------------------------ Authentification
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.LOGIN_RATE_LIMIT || 30), standardHeaders: true, legacyHeaders: false, message: { error: 'Trop de tentatives, réessayez plus tard.' } });

core.post('/auth/login', loginLimiter, ah(async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().email('Courriel invalide'), password: z.string().min(1) }), req.body);
  const u = await one<any>('SELECT * FROM users WHERE lower(email)=lower($1)', [email]);
  if (u?.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(423, 'Compte temporairement verrouillé après plusieurs échecs. Réessayez dans 15 minutes.');
  if (!u || !u.active || !(await checkPassword(password, u.password_hash))) {
    if (u) await q(`UPDATE users SET failed_logins=failed_logins+1, locked_until=CASE WHEN failed_logins+1>=5 THEN now()+interval '15 minutes' ELSE NULL END WHERE id=$1`, [u.id]);
    throw new HttpError(401, 'Identifiants incorrects.');
  }
  if (u.access_until && String(u.access_until) < new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Casablanca' })) throw new HttpError(403, `Accès expiré depuis le ${String(u.access_until).split('-').reverse().join('/')} : contactez l'administrateur du club.`);
  await q('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [u.id]);
  const token = await createSession(u.id, req.ip);
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: Number(process.env.SESSION_HOURS || 12) * 3600 * 1000, path: '/' });
  req.user = toAuthUser(u);
  await audit(req, 'login', 'users', u.id, null, null);
  res.json({ ok: true });
}));

core.post('/auth/logout', ah(async (req, res) => {
  await destroySession(req.cookies?.[SESSION_COOKIE]);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
}));

core.get('/auth/me', ah(async (req, res) => {
  const u = requireAuth(req);
  const club = await one<any>('SELECT c.*, l.sha256 logo_version FROM clubs c LEFT JOIN club_logos l ON l.club_id=c.id WHERE c.id=$1', [u.club_id]);
  // Sans logo enregistré : logo officiel fourni par le club (jamais pour le club de démonstration)
  if (club && !club.logo_version && !club.is_demo && officialLogo()) { club.logo_version = OFFICIAL_LOGO_SHA256; club.logo_official_default = true; }
  const departments = u.departments ? await q('SELECT id, name FROM departments WHERE id = ANY($1::int[]) ORDER BY name', [u.departments]) : null;
  res.json({ user: { id: u.id, club_id: u.club_id, email: u.email, full_name: u.full_name, role: u.role, access_until: u.access_until ?? null }, role_label: ROLE_LABELS[u.role], permissions: u.perms, departments, restricted: !!u.departments, club });
}));

core.post('/auth/password', ah(async (req, res) => {
  const u = requireAuth(req);
  const { current, next } = parse(z.object({ current: z.string(), next: zPassword }), req.body);
  const row = await one<any>('SELECT password_hash FROM users WHERE id=$1', [u.id]);
  if (!(await checkPassword(current, row.password_hash))) throw new HttpError(400, 'Mot de passe actuel incorrect.');
  await q('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await hashPassword(next)]);
  await q('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [u.id, crypto.createHash('sha256').update(req.cookies[SESSION_COOKIE]).digest('hex')]);
  await audit(req, 'update', 'users.password', u.id, null, null);
  res.json({ ok: true });
}));

// ------------------------------------------------------------ Utilisateurs
core.get('/roles', ah(async (req, res) => { requireAuth(req); res.json(ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r], permissions: ROLE_PERMISSIONS[r] }))); }));
core.get('/permissions', requirePerm('users.manage'), ah(async (_req, res) => { res.json({ permissions: PERMISSIONS.filter((p) => !ADMIN_ONLY.includes(p)), admin_only: ADMIN_ONLY }); }));

core.get('/users', requirePerm('dashboard.read'), ah(async (req, res) => {
  // Liste minimale (pour les sélecteurs de responsables) ; détails complets réservés à l'administration
  const full = userCan(req, 'users.manage');
  const withDeleted = full && req.query.deleted === '1';
  res.json(await q(`SELECT id, full_name, role${full ? ', email, active, last_login_at, created_at, permissions, department_ids, access_until, deleted_at' : ''} FROM users WHERE club_id=$1${withDeleted ? '' : ' AND deleted_at IS NULL'} ORDER BY full_name`, [req.user!.club_id]));
}));
const accessSchema = {
  permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length).nullable(),     // null : droits du rôle
  department_ids: z.array(zId).max(50).nullable(),                                     // null ou [] : tous les départements
  access_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
};
async function checkAccess(req: any, d: { role?: Role; permissions?: string[] | null; department_ids?: number[] | null }) {
  if (d.permissions && d.permissions.some((p) => ADMIN_ONLY.includes(p as any))) throw new HttpError(400, 'La gestion des utilisateurs et des paramètres est réservée au rôle Administrateur.');
  if (d.department_ids?.length) {
    const n = (await one<any>('SELECT COUNT(*)::int n FROM departments WHERE club_id=$1 AND id = ANY($2::int[])', [req.user!.club_id, d.department_ids])).n;
    if (n !== new Set(d.department_ids).size) throw new HttpError(400, 'Département invalide.');
  }
}
const USER_COLS = 'id,email,full_name,role,active,permissions,department_ids,access_until';
core.post('/users', requirePerm('users.manage'), ah(async (req, res) => {
  const d = parse(z.object({ email: z.string().email(), full_name: zText(120).min(2), role: z.enum(ROLES), password: zPassword, ...Object.fromEntries(Object.entries(accessSchema).map(([k, v]) => [k, v.optional()])) }), req.body) as any;
  await checkAccess(req, d);
  const row = await one<any>(`INSERT INTO users(club_id,email,full_name,role,password_hash,permissions,department_ids,access_until) VALUES ($1,lower($2),$3,$4,$5,$6,$7,$8) RETURNING ${USER_COLS}`,
    [req.user!.club_id, d.email, d.full_name, d.role, await hashPassword(d.password), d.role === 'admin' ? null : d.permissions ?? null, d.role === 'admin' || !d.department_ids?.length ? null : d.department_ids, d.access_until ?? null]);
  await audit(req, 'create', 'users', row.id, null, row);
  res.status(201).json(row);
}));
core.put('/users/:id', requirePerm('users.manage'), ah(async (req, res) => {
  const d = parse(z.object({ full_name: zText(120).min(2), role: z.enum(ROLES), active: z.boolean(), password: zPassword, ...accessSchema }).partial(), req.body) as any;
  const before = await one<any>(`SELECT ${USER_COLS} FROM users WHERE id=$1 AND club_id=$2 AND deleted_at IS NULL`, [req.params.id, req.user!.club_id]);
  if (!before) throw new HttpError(404, 'Utilisateur introuvable.');
  const self = Number(req.params.id) === req.user!.id;
  if (self && (d.active === false || (d.role && d.role !== 'admin') || d.access_until)) throw new HttpError(400, 'Vous ne pouvez pas désactiver, limiter ou rétrograder votre propre compte.');
  await checkAccess(req, d);
  const role = d.role ?? before.role;
  if (role === 'admin') { d.permissions = null; d.department_ids = null; }
  if (d.department_ids && !d.department_ids.length) d.department_ids = null;
  const sets: string[] = []; const vals: any[] = [req.params.id];
  for (const k of ['full_name', 'role', 'active', 'permissions', 'department_ids', 'access_until'] as const) if (d[k] !== undefined) { vals.push(d[k]); sets.push(`${k}=$${vals.length}`); }
  if (d.password) { vals.push(await hashPassword(d.password)); sets.push(`password_hash=$${vals.length}`); }
  if (!sets.length) return res.json(before);
  const row = await one(`UPDATE users SET ${sets.join(',')} WHERE id=$1 RETURNING ${USER_COLS}`, vals);
  if (d.active === false || d.password) await q('DELETE FROM sessions WHERE user_id=$1', [req.params.id]);
  await audit(req, 'update', 'users', req.params.id, before, { ...row, password: d.password ? '(modifié)' : undefined });
  res.json(row);
}));
/** Suppression d'un compte. Sans aucune saisie : suppression définitive. Sinon : compte retiré (connexion impossible, adresse
 *  libérée pour un nouveau compte), son nom restant dans l'historique des opérations qu'il a faites. */
core.delete('/users/:id', requirePerm('users.manage'), ah(async (req, res) => {
  const u = await one<any>('SELECT * FROM users WHERE id=$1 AND club_id=$2 AND deleted_at IS NULL', [req.params.id, req.user!.club_id]);
  if (!u) throw new HttpError(404, 'Utilisateur introuvable.');
  if (u.id === req.user!.id) throw new HttpError(400, 'Vous ne pouvez pas supprimer votre propre compte.');
  if (u.role === 'admin' && u.active) {
    const n = (await one<any>(`SELECT COUNT(*)::int n FROM users WHERE club_id=$1 AND role='admin' AND active AND deleted_at IS NULL AND id<>$2`, [u.club_id, u.id])).n;
    if (!n) throw new HttpError(409, 'C’est le dernier administrateur actif du club : créez-en un autre avant de supprimer ce compte.');
  }
  const reason = String(req.body?.reason ?? '').trim().slice(0, 300) || null;
  const mode = await tx(async (c) => {
    const refs = (await c.query(`SELECT c.conrelid::regclass::text t, a.attname col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
      WHERE c.contype='f' AND c.confrelid='users'::regclass AND c.conrelid::regclass::text NOT IN ('sessions','audit_log')`)).rows;
    let used = false;
    for (const r of refs) if ((await c.query(`SELECT 1 FROM ${r.t} WHERE ${r.col}=$1 LIMIT 1`, [u.id])).rows.length) { used = true; break; }
    const snap = { id: u.id, email: u.email, full_name: u.full_name, role: u.role, department_ids: u.department_ids, permissions: u.permissions, access_until: u.access_until };
    await c.query('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    if (!used) {
      await c.query('DELETE FROM users WHERE id=$1', [u.id]);
      await audit(req, 'delete', 'users', u.id, snap, null, reason ?? 'Compte supprimé (aucune saisie)', c);
      return 'supprime';
    }
    await c.query(`UPDATE users SET deleted_at=now(), active=FALSE, email=$2, permissions=NULL, department_ids=NULL, failed_logins=0, locked_until=NULL WHERE id=$1`,
      [u.id, `supprime-${u.id}-${Date.now()}@compte-supprime.invalid`]);
    await audit(req, 'delete', 'users', u.id, snap, { conserve_dans_historique: u.full_name }, reason ?? 'Compte supprimé (nom conservé dans l’historique de ses saisies)', c);
    return 'retire';
  });
  res.json({ ok: true, mode });
}));

// ------------------------------------------------------------ Club et paramètres
core.put('/club', requirePerm('settings.manage'), ah(async (req, res) => {
  const d = parse(z.object({
    name: zText(150).min(2), short_name: opt(zText(30)), level: z.enum(['amateur', 'semi_professionnel', 'professionnel']),
    logo_url: opt(z.string().url().or(z.literal(''))), primary_color: opt(z.string().regex(/^#[0-9a-fA-F]{6}$/)), address: opt(zText()), phone: opt(zText(40)), email: opt(z.string().email().or(z.literal(''))),
    modules: z.object({ sport: z.boolean(), formation: z.boolean(), gouvernance: z.boolean() }),
    data_retention_years: z.number().int().min(1).max(50),
  }).partial(), req.body);
  const before = await one('SELECT * FROM clubs WHERE id=$1', [req.user!.club_id]);
  const keys = Object.keys(d);
  const row = await one(`UPDATE clubs SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE id=$1 RETURNING *`,
    [req.user!.club_id, ...keys.map((k) => { const v = (d as any)[k]; return v && typeof v === 'object' ? JSON.stringify(v) : v; })]);
  await audit(req, 'update', 'clubs', req.user!.club_id, before, row);
  res.json(row);
}));

crud(core, { path: '/seasons', table: 'seasons', read: 'dashboard.read', write: 'settings.manage', order: 't.start_date DESC', noDelete: true,
  schema: z.object({ label: zText(30).min(4), start_date: zDate, end_date: zDate, status: z.enum(['ouverte', 'cloturee']).optional() }) });
crud(core, { path: '/departments', table: 'departments', read: 'dashboard.read', write: 'settings.manage', order: 't.name',
  select: `SELECT t.*, (SELECT COUNT(*)::int FROM teams x WHERE x.department_id=t.id) teams_count, (SELECT COUNT(*)::int FROM youth_categories y WHERE y.department_id=t.id) categories_count FROM departments t`,
  schema: z.object({ name: zText(80).min(2), active: z.boolean().optional() }),
  scopeList: async (req, p) => inList('t.id', (await scopeOf(req))?.deps, p) });
crud(core, { path: '/categories', table: 'categories', read: 'dashboard.read', write: 'settings.manage', order: 't.kind DESC, t.sort, t.name', filters: ['kind'], noDelete: true,
  schema: z.object({ kind: z.enum(['recette', 'depense']), code: zText(10).min(2), name: zText(100).min(2), is_personnel: z.boolean().optional(), is_operating: z.boolean().optional(),
    is_sport: z.boolean().optional(), is_youth: z.boolean().optional(), is_transfer: z.boolean().optional(), active: z.boolean().optional(), sort: z.number().int().optional() }) });
crud(core, { path: '/third-parties', table: 'third_parties', read: 'dashboard.read', write: 'finance.write', order: 't.name',
  schema: z.object({ name: zText(150).min(2), type: z.enum(['sponsor', 'institution', 'fournisseur', 'joueur', 'staff', 'supporter', 'autre']), ice: opt(zText(20)), contact: opt(zText(200)) }) });

// ------------------------------------------------------------ Périodes (complétude / clôture)
core.get('/periods', requirePerm('dashboard.read'), ah(async (req, res) => {
  res.json(await q(`SELECT p.*, u.full_name updated_by_name FROM periods p LEFT JOIN users u ON u.id=p.updated_by WHERE p.club_id=$1 ORDER BY month DESC`, [req.user!.club_id]));
}));
core.put('/periods/:month', requirePerm('period.manage'), ah(async (req, res) => {
  const { status, reason } = parse(z.object({ status: z.enum(['ouverte', 'saisie_complete', 'cloturee']), reason: opt(zText()) }), req.body);
  const month = monthStart(parse(zDate, req.params.month));
  const before = await one<any>('SELECT * FROM periods WHERE club_id=$1 AND month=$2', [req.user!.club_id, month]);
  if (before?.status === 'cloturee' && status !== 'cloturee') {
    if (!userCan(req, 'validated.edit')) throw new HttpError(403, "La réouverture d'une période clôturée est réservée à l'administrateur.");
    if (!reason || reason.length < 5) throw new HttpError(400, 'Motif obligatoire pour rouvrir une période clôturée.');
  }
  const row = await one(`INSERT INTO periods(club_id,month,status,updated_by) VALUES ($1,$2,$3,$4)
    ON CONFLICT (club_id,month) DO UPDATE SET status=EXCLUDED.status, updated_by=EXCLUDED.updated_by, updated_at=now() RETURNING *`, [req.user!.club_id, month, status, req.user!.id]);
  await audit(req, status === 'cloturee' ? 'close' : 'update', 'periods', month, before ?? null, row, reason);
  res.json(row);
}));

// ------------------------------------------------------------ Journal d'audit
core.get('/audit', requirePerm('audit.read'), ah(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1); const size = 50;
  const params: any[] = [req.user!.club_id]; let where = 'club_id=$1';
  if (req.query.entity) { params.push(req.query.entity); where += ` AND entity=$${params.length}`; }
  if (req.query.action) { params.push(req.query.action); where += ` AND action=$${params.length}`; }
  if (req.query.search) { params.push(`%${req.query.search}%`); where += ` AND (user_label ILIKE $${params.length} OR entity_id ILIKE $${params.length} OR reason ILIKE $${params.length})`; }
  const total = (await one<any>(`SELECT COUNT(*)::int n FROM audit_log WHERE ${where}`, params))!.n;
  const rows = await q(`SELECT * FROM audit_log WHERE ${where} ORDER BY at DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, params);
  res.json({ total, page, size, rows });
}));

// ------------------------------------------------------------ Logo du club (en-tête de l'application et des PDF)
const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 } });
export function imageMime(b: Buffer): 'image/png' | 'image/jpeg' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}
core.get('/club/logo', ah(async (req, res) => {
  const u = requireAuth(req);
  let l = await one<any>('SELECT mime, data_b64, sha256 FROM club_logos WHERE club_id=$1', [u.club_id]);
  if (!l) {
    const demo = (await one<any>('SELECT is_demo FROM clubs WHERE id=$1', [u.club_id]))?.is_demo; const off = officialLogo();
    if (demo || !off) throw new HttpError(404, 'Aucun logo enregistré.');
    l = { mime: 'image/jpeg', data_b64: off.toString('base64'), sha256: OFFICIAL_LOGO_SHA256 };
  }
  res.setHeader('Content-Type', l.mime); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Content-Disposition', `inline; filename="logo.${l.mime === 'image/png' ? 'png' : 'jpg'}"`);
  res.end(Buffer.from(l.data_b64, 'base64'));
}));
core.put('/club/logo', requirePerm('settings.manage'), logoUpload.single('file'), ah(async (req, res) => {
  const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  const mime = imageMime(f.buffer);   // type vérifié sur le contenu, pas sur le nom du fichier
  if (!mime) throw new HttpError(400, 'Le logo doit être une image PNG ou JPEG.');
  if (f.size > 1024 * 1024) throw new HttpError(400, 'Logo trop lourd (1 Mo maximum).');
  const sha = crypto.createHash('sha256').update(f.buffer).digest('hex');
  const before = await one<any>('SELECT mime, sha256, updated_at FROM club_logos WHERE club_id=$1', [req.user!.club_id]);
  await q(`INSERT INTO club_logos(club_id,mime,data_b64,sha256,updated_by) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (club_id) DO UPDATE SET mime=EXCLUDED.mime, data_b64=EXCLUDED.data_b64, sha256=EXCLUDED.sha256, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [req.user!.club_id, mime, f.buffer.toString('base64'), sha, req.user!.id]);
  await audit(req, before ? 'update' : 'create', 'club_logos', req.user!.club_id, before ?? null, { mime, sha256: sha, taille: f.size });
  res.json({ ok: true, mime, sha256: sha });
}));
core.delete('/club/logo', requirePerm('settings.manage'), ah(async (req, res) => {
  const before = await one<any>('SELECT mime, sha256, updated_at FROM club_logos WHERE club_id=$1', [req.user!.club_id]);
  if (!before) return res.json({ ok: true });
  await q('DELETE FROM club_logos WHERE club_id=$1', [req.user!.club_id]);
  await audit(req, 'delete', 'club_logos', req.user!.club_id, before, null);
  res.json({ ok: true });
}));

// ------------------------------------------------------------ Pièces justificatives
const ALLOWED = new Set(['application/pdf', 'image/jpeg', 'image/png', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv']);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

core.post('/attachments', requirePerm('dashboard.read'), upload.single('file'), ah(async (req, res) => {
  if (!['finance.write', 'contracts.write', 'governance.write', 'sport.write', 'youth.write'].some((p) => userCan(req, p as any))) throw new HttpError(403, 'Accès refusé.');
  const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  if (!ALLOWED.has(f.mimetype)) throw new HttpError(400, 'Type de fichier non autorisé (PDF, JPEG, PNG, XLSX, CSV).');
  const sha = crypto.createHash('sha256').update(f.buffer).digest('hex');
  const name = crypto.randomUUID();
  fs.writeFileSync(path.join(UPLOAD_DIR, name), f.buffer, { mode: 0o600 });
  const row = await one<any>('INSERT INTO attachments(club_id,filename,mime,size,storage_name,sha256,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,filename,mime,size,sha256,uploaded_at',
    [req.user!.club_id, path.basename(f.originalname).slice(0, 200), f.mimetype, f.size, name, sha, req.user!.id]);
  await audit(req, 'create', 'attachments', row.id, null, row);
  res.status(201).json(row);
}));
core.get('/attachments/:id', ah(async (req, res) => {
  requireAuth(req);
  const a = await one<any>('SELECT * FROM attachments WHERE id=$1 AND club_id=$2', [req.params.id, req.user!.club_id]);
  if (!a) throw new HttpError(404, 'Pièce introuvable.');
  if (!(await canOpenAttachment(req, a))) throw new HttpError(403, 'Accès refusé : vos droits ne permettent pas d’ouvrir cette pièce.');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(a.filename)}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(fs.readFileSync(path.join(UPLOAD_DIR, a.storage_name)));
}));

export { tx };
