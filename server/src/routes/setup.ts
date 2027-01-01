// Démarrage : santé, création du premier club, création d'un nouveau club par un administrateur.
import { Router } from 'express';
import { one } from '../db/index.js';
import { ah, parse, HttpError, requirePerm, audit } from '../lib/http.js';
import { createClubWithAdmin, clubSchema } from '../lib/club.js';

export const setup = Router();

setup.get('/health', ah(async (_req, res) => { await one('SELECT 1'); res.json({ ok: true, time: new Date().toISOString() }); }));
// Premier démarrage : uniquement si la base est vide
setup.get('/setup', ah(async (_req, res) => { res.json({ needed: !(await one('SELECT 1 FROM clubs LIMIT 1')) }); }));
setup.post('/setup', ah(async (req, res) => {
  if (await one('SELECT 1 FROM clubs LIMIT 1')) throw new HttpError(409, 'Installation déjà effectuée.');
  const d = parse(clubSchema, req.body);
  const r = await createClubWithAdmin(d);
  res.status(201).json({ club_id: r.club.id, admin: r.admin.email });
}));
setup.post('/clubs', requirePerm('users.manage'), ah(async (req, res) => {
  if (req.user!.role !== 'admin') throw new HttpError(403, 'Réservé aux administrateurs.');
  const d = parse(clubSchema, req.body);
  const r = await createClubWithAdmin(d);
  await audit(req, 'create', 'clubs', r.club.id, null, { name: r.club.name, admin: r.admin.email });
  res.status(201).json({ club_id: r.club.id, admin: r.admin.email });
}));
