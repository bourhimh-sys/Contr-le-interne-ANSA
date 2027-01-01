// Suppression de n'importe quelle saisie (avec impact affiché avant confirmation) et corbeille.
import { Router } from 'express';
import { q, tx, pool } from '../db/index.js';
import { ah, requirePerm, HttpError, userCan } from '../lib/http.js';
import { ENTITIES, planDeletion, executeDeletion, restoreRecord, purgeRecord } from '../lib/deletion.js';

export const deletion = Router();
const num = (v: any) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Identifiant invalide.'); return n; };
const reasonOf = (req: any) => String(req.body?.reason ?? '').trim().slice(0, 300) || null;

/** Ce que la suppression entraînerait (aucune modification). */
deletion.get('/deletion/:entity/:id', requirePerm('dashboard.read'), ah(async (req, res) => {
  res.json((await planDeletion(pool, req, String(req.params.entity), num(req.params.id))).impact);
}));
deletion.delete('/deletion/:entity/:id', requirePerm('dashboard.read'), ah(async (req, res) => {
  res.json(await tx((c) => executeDeletion(c, req, String(req.params.entity), num(req.params.id), reasonOf(req))));
}));

// ------------------------------------------------------------ Corbeille
const visible = (req: any, entity: string) => { const e = ENTITIES[entity]; return userCan(req, 'settings.manage') || (!!e && e.perms.some((p) => userCan(req, p))); };
deletion.get('/corbeille', requirePerm('dashboard.read'), ah(async (req: any, res) => {
  const rows = await q<any>(`SELECT r.id, r.entity, r.entity_id, r.label, r.summary, r.reason, r.deleted_at, r.restored_at, u.full_name deleted_by_name, v.full_name restored_by_name
    FROM deleted_records r LEFT JOIN users u ON u.id=r.deleted_by LEFT JOIN users v ON v.id=r.restored_by WHERE r.club_id=$1 ORDER BY r.deleted_at DESC, r.id DESC LIMIT 1000`, [req.user.club_id]);
  res.json(rows.filter((r) => visible(req, r.entity)));
}));
deletion.post('/corbeille/:id/restore', requirePerm('dashboard.read'), ah(async (req, res) => {
  res.json(await tx((c) => restoreRecord(c, req, num(req.params.id))));
}));
deletion.delete('/corbeille/:id', requirePerm('settings.manage'), ah(async (req, res) => {
  res.json(await tx((c) => purgeRecord(c, req, num(req.params.id))));
}));
