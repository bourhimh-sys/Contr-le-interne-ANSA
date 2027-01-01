// Transfert des données de la version autonome vers la base centrale : copie à l'identique, pièces jointes vérifiées,
// club de démonstration écarté, comptes utilisables, base cible non vide refusée.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { pool, q } from '../src/db/index.js';
import { createApp } from '../src/app.js';
import { UPLOAD_DIR } from '../src/lib/storage.js';
import { importAutonome } from '../scripts/import-autonome.js';

const MIG = path.resolve(__dirname, '../src/db/migrations');
const parsers = { 20: (v: string) => Number(v), 1700: (v: string) => Number(v), 1082: (v: string) => v } as any;

async function standaloneCopy(upTo: string) {
  // base « version autonome » d'une version antérieure de l'application (schéma jusqu'à upTo)
  const pg = await PGlite.create({ parsers });
  await pg.exec(`CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pg.exec(`CREATE TABLE attachment_blobs (storage_name TEXT PRIMARY KEY, data BYTEA NOT NULL)`);
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) {
    if (f > upTo) break;
    await pg.exec(fs.readFileSync(path.join(MIG, f), 'utf8')); await pg.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
  }
  const hash = bcrypt.hashSync('MotDePasse2026', 10);
  const club = (await pg.query<any>(`INSERT INTO clubs(name, short_name, points_rules) VALUES ('Association Najah Souss Agadir','ANSA','{"win":1,"draw":0,"loss":0}') RETURNING id`)).rows[0].id;
  const demo = (await pg.query<any>(`INSERT INTO clubs(name, is_demo) VALUES ('FC Démonstration', true) RETURNING id`)).rows[0].id;
  await pg.query(`INSERT INTO users(club_id,email,full_name,password_hash,role) VALUES ($1,'hassan@ansa.test','Hassan','${hash}','admin'),($1,'secretariat@ansa.test','Secrétariat','${hash}','administratif'),($2,'admin@demo.club','Démo','${hash}','admin')`, [club, demo]);
  const season = (await pg.query<any>(`INSERT INTO seasons(club_id,label,start_date,end_date) VALUES ($1,'2026-2027','2026-07-01','2027-06-30') RETURNING id`, [club])).rows[0].id;
  const team = (await pg.query<any>(`INSERT INTO teams(club_id,name,is_first_team) VALUES ($1,'Équipe première',true) RETURNING id`, [club])).rows[0].id;
  const comp = (await pg.query<any>(`INSERT INTO competitions(club_id,season_id,team_id,name) VALUES ($1,$2,$3,'Championnat Amateur 1') RETURNING id`, [club, season, team])).rows[0].id;
  const pdf = Buffer.from('%PDF-1.4 feuille de match fictive');
  const sha = crypto.createHash('sha256').update(pdf).digest('hex');
  await pg.query('INSERT INTO attachment_blobs VALUES ($1,$2)', ['piece-1', new Uint8Array(pdf)]);
  const att = (await pg.query<any>(`INSERT INTO attachments(club_id,filename,mime,size,storage_name,sha256) VALUES ($1,'feuille.pdf','application/pdf',$2,'piece-1',$3) RETURNING id`, [club, pdf.length, sha])).rows[0].id;
  const m1 = (await pg.query<any>(`INSERT INTO matches(competition_id,match_date,opponent,home,goals_for,goals_against,attachment_id) VALUES ($1,'2026-10-10','CASS',true,1,0,$2) RETURNING id`, [comp, att])).rows[0].id;
  await pg.query(`INSERT INTO matches(competition_id,match_date,opponent,home,goals_for,goals_against) VALUES ($1,'2026-10-17','ARSB',false,2,1)`, [comp]);
  const p = (await pg.query<any>(`INSERT INTO players(club_id,full_name,team_id) VALUES ($1,'Joueur Fictif',$2) RETURNING id`, [club, team])).rows[0].id;
  await pg.query(`INSERT INTO appearances(match_id,player_id,minutes,starter) VALUES ($1,$2,90,true)`, [m1, p]);
  await pg.query(`INSERT INTO audit_log(club_id,action,entity,entity_id,reason) VALUES ($1,'create','matches',$2,'historique conservé')`, [club, String(m1)]);
  return pg;
}

beforeAll(async () => { await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); fs.rmSync(path.join(UPLOAD_DIR, 'piece-1'), { force: true }); });
afterAll(async () => { await pool.end(); });

describe('Transfert de la version autonome vers la base centrale', () => {
  it('copie à l’identique (mêmes identifiants), pièces jointes vérifiées, démo écartée, historique conservé', async () => {
    const src = await standaloneCopy('005_archives.sql');
    const r = await importAutonome(src, { withDemo: false, fileName: 'sauvegarde.tar.gz' });
    expect(r.report.every((x) => x.identique)).toBe(true);
    expect(r.report.find((x) => x.table === 'matches')).toMatchObject({ source: 2, cible: 2 });
    expect(r.demo).toBe(1); expect(r.files).toBe(1); expect(r.problems).toEqual([]);
    expect(fs.readFileSync(path.join(UPLOAD_DIR, 'piece-1')).toString()).toContain('feuille de match fictive');
    expect((await q<any>('SELECT name FROM clubs')).map((c) => c.name)).toEqual(['Association Najah Souss Agadir']);
    expect((await q<any>(`SELECT reason FROM audit_log WHERE action='create'`))[0].reason).toBe('historique conservé');
    // barème erroné de l'ancienne version corrigé par la migration, ancienne valeur tracée
    expect((await q<any>(`SELECT before FROM audit_log WHERE action='migration'`))[0].before.points_rules).toEqual({ win: 1, draw: 0, loss: 0 });
    await src.close();
  }, 60_000);

  it('les comptes existants se connectent sur le serveur ; deux utilisateurs voient les mêmes données ; droits respectés', async () => {
    const app = createApp();
    const admin = request.agent(app), secr = request.agent(app);
    expect((await admin.post('/api/auth/login').send({ email: 'hassan@ansa.test', password: 'MotDePasse2026' })).status).toBe(200);
    expect((await secr.post('/api/auth/login').send({ email: 'secretariat@ansa.test', password: 'MotDePasse2026' })).status).toBe(200);
    const season = (await q<any>('SELECT id FROM seasons'))[0].id;
    expect((await admin.get(`/api/kpis?season_id=${season}&month=2026-10-01`)).body.sport.cumul).toMatchObject({ matchs: 2, victoires: 2, points: 6 });
    // une saisie faite par l'un est immédiatement visible par l'autre
    const comp = (await q<any>('SELECT id FROM competitions'))[0].id;
    expect((await admin.post('/api/matches').send({ competition_id: comp, match_date: '2026-10-24', opponent: 'RCAZ', home: true, goals_for: 0, goals_against: 0 })).status).toBe(201);
    expect((await secr.get('/api/dashboard?season_id=' + season + '&month=2026-10-01')).status).toBe(200);
    expect((await admin.get(`/api/kpis?season_id=${season}&month=2026-10-01`)).body.sport.cumul).toMatchObject({ matchs: 3, points: 7 });
    // le secrétariat ne modifie ni les matchs ni les finances
    expect((await secr.post('/api/matches').send({ competition_id: comp, match_date: '2026-10-31', opponent: 'X', home: true })).status).toBe(403);
    expect((await secr.post('/api/expenses').send({})).status).toBe(403);
    // nouvel identifiant sans conflit après la copie (compteurs remis à niveau)
    const ids = (await q<any>('SELECT id FROM matches ORDER BY id')).map((m) => m.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('refuse d’écrire dans une base qui contient déjà des données', async () => {
    const src = await standaloneCopy('007_points_officiels.sql');
    await expect(importAutonome(src, { withDemo: false })).rejects.toThrow(/déjà/);
    await src.close();
  }, 60_000);
});
