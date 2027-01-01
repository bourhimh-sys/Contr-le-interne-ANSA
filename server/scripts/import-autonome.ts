// Transfert des données de la version autonome (fichier HTML, données dans le navigateur) vers la base centrale PostgreSQL.
//
// Entrée : le fichier « Sauvegarde locale » téléchargé depuis la version autonome (club-cdg-sauvegarde-AAAA….tar.gz).
// Le fichier n'est jamais modifié : il est ouvert en mémoire avec le même moteur que la version autonome (PGlite),
// mis au même niveau de schéma que le serveur, puis copié table par table, avec les mêmes identifiants.
// Les pièces jointes (PDF des feuilles de match, comptes rendus, justificatifs) sont réécrites dans UPLOAD_DIR et
// leur empreinte SHA-256 est contrôlée. Les comptes utilisateurs et leurs mots de passe (hachés) sont conservés.
//
// Contrôles : la base cible doit être vide (aucun club) ; à la fin, chaque table est comparée à la source
// (nombre de lignes et empreinte du contenu) et un rapport est écrit. En cas d'écart, rien n'est enregistré.
//
// Usage : DATABASE_URL=… UPLOAD_DIR=… npx tsx scripts/import-autonome.ts <sauvegarde.tar.gz> [--avec-demo]
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pool, migrate } from '../src/db/index.js';
import { UPLOAD_DIR } from '../src/lib/storage.js';


const SKIP = new Set(['schema_migrations', 'sessions', 'attachment_blobs']);
const here = path.dirname(fileURLToPath(import.meta.url));
const log = (s: string) => console.log(s);

type Db = { query: (sql: string, p?: any[]) => Promise<{ rows: any[] }> };

async function tableHash(db: Db, t: string, cols: string[]) {
  const c = cols.map((x) => `"${x}"`).join(',');
  const r = (await db.query(`SELECT COUNT(*)::int n, md5(COALESCE(string_agg(md5(ROW(${c})::text), '' ORDER BY md5(ROW(${c})::text)), '')) h FROM "${t}"`)).rows[0];
  return { n: Number(r.n), h: r.h as string };
}

export async function importAutonome(pg: PGlite, opts: { withDemo: boolean; fileName?: string }) {
  const src: Db = pg as any;
  // 1. Schéma de la copie source au niveau du serveur (migrations manquantes appliquées en mémoire uniquement)
  await src.query("SET TIME ZONE 'Africa/Casablanca'");
  const dir = path.join(here, '../src/db/migrations');
  const done = new Set((await src.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) if (!done.has(f)) {
    await pg.transaction(async (t) => { await t.exec(fs.readFileSync(path.join(dir, f), 'utf8')); await t.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]); });
    log(`  schéma de la sauvegarde mis à niveau : ${f}`);
  }

  const sourceCols = new Map<string, string[]>();
  for (const r of (await src.query(`SELECT table_name, array_agg(column_name::text ORDER BY ordinal_position) c FROM information_schema.columns WHERE table_schema='public' GROUP BY 1`)).rows) sourceCols.set(r.table_name, r.c);

  // 2. Base cible : schéma à jour et vide
  await migrate(false);
  const existing = (await pool.query('SELECT COUNT(*)::int n FROM clubs')).rows[0].n;
  if (existing) throw new Error(`La base cible contient déjà ${existing} club(s). Le transfert se fait vers une base neuve, pour ne rien écraser.`);

  const tables = (await src.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.table_name).filter((t) => !SKIP.has(t));
  const cols = async (db: Db, t: string) => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [t])).rows.map((r) => r.column_name);
  const fks = (await pool.query(`SELECT c.conrelid::regclass::text child, a.attname col, c.confrelid::regclass::text parent FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1] WHERE c.contype='f' AND array_length(c.conkey,1)=1`)).rows;

  const report: { table: string; source: number; cible: number; identique: boolean }[] = [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL TIME ZONE 'Africa/Casablanca'");
    // 3. Copie table par table : chaque table après celles qu'elle référence ; référence croisée posée après coup
    const pending = [...tables];
    const later: { t: string; col: string; id: any; v: any }[] = [];
    // seules comptent les références effectivement renseignées dans la sauvegarde
    const used = new Set<string>();
    for (const f of fks) if (tables.includes(f.child) && (sourceCols.get(f.child) ?? []).includes(f.col) && (await src.query(`SELECT 1 FROM "${f.child}" WHERE "${f.col}" IS NOT NULL LIMIT 1`)).rows.length) used.add(`${f.child}.${f.col}`);
    const nullable = new Set((await pool.query(`SELECT table_name||'.'||column_name k FROM information_schema.columns WHERE table_schema='public' AND is_nullable='YES'`)).rows.map((r) => r.k));
    while (pending.length) {
      const left = new Set(pending);
      const deps = (t: string) => fks.filter((f) => f.child === t && f.parent !== t && left.has(f.parent) && used.has(`${f.child}.${f.col}`));
      let i = pending.findIndex((t) => deps(t).length === 0);
      let deferred: any[] = [];
      if (i < 0) {   // référence croisée : on commence par une table dont les liens restants peuvent être posés après coup
        i = pending.findIndex((t) => (sourceCols.get(t) ?? []).includes('id') && deps(t).every((f) => nullable.has(`${f.child}.${f.col}`)));
        if (i < 0) throw new Error(`Ordre de copie impossible (${pending.join(', ')}).`);
        deferred = deps(pending[i]);
      }
      const t = pending.splice(i, 1)[0];
      const tc = await cols(client, t); const sc = await cols(src, t);
      const common = tc.filter((c) => sc.includes(c));
      const missing = sc.filter((c) => !tc.includes(c));
      if (missing.length) throw new Error(`Colonnes de la sauvegarde absentes du serveur (${t} : ${missing.join(', ')}) : mettez d'abord le serveur à jour.`);
      // par identifiant : une ligne qui en référence une autre de la même table (paiements d'un même versement) vient toujours après elle
      const rows = (await src.query(`SELECT ${common.map((c) => `"${c}"`).join(',')} FROM "${t}"${common.includes('id') ? ' ORDER BY id' : ''}`)).rows;
      for (const r of rows) for (const f of deferred) if (r[f.col] != null) { later.push({ t, col: f.col, id: r.id, v: r[f.col] }); r[f.col] = null; }
      const list = common.map((c) => `"${c}"`).join(',');
      for (let k = 0; k < rows.length; k += 500)
        await client.query(`INSERT INTO "${t}"(${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::"${t}", $1::jsonb)`, [JSON.stringify(rows.slice(k, k + 500))]);
    }
    for (const l of later) await client.query(`UPDATE "${l.t}" SET "${l.col}"=$2 WHERE id=$1`, [l.id, l.v]);
    // 4. Compteurs d'identifiants
    for (const t of tables) {
      if (!(sourceCols.get(t) ?? []).includes('id')) continue;
      const seq = (await client.query(`SELECT pg_get_serial_sequence($1, 'id') s`, [`public."${t}"`])).rows[0]?.s;
      if (seq) await client.query(`SELECT setval($1, COALESCE((SELECT MAX(id) FROM "${t}"), 1), (SELECT MAX(id) IS NOT NULL FROM "${t}"))`, [seq]);
    }
    // 5. Vérification : contenu identique, table par table
    for (const t of tables) {
      const tc = (await cols(client, t)).filter((c) => (sourceCols.get(t) ?? []).includes(c));
      const [a, b] = [await tableHash(src, t, tc), await tableHash(client, t, tc)];
      report.push({ table: t, source: a.n, cible: b.n, identique: a.n === b.n && a.h === b.h });
    }
    const bad = report.filter((r) => !r.identique);
    if (bad.length) throw new Error(`Écart après copie : ${bad.map((b) => `${b.table} (${b.source} → ${b.cible})`).join(', ')}. Rien n'a été enregistré.`);
    // 6. Club de démonstration (données fictives) : non transféré, sauf demande
    let demo = 0;
    if (!opts.withDemo) {
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      demo = (await client.query('DELETE FROM clubs WHERE is_demo RETURNING id')).rows.length;
    }
    await client.query(`INSERT INTO audit_log(club_id, user_label, action, entity, reason, after) SELECT id, 'Transfert de la version autonome', 'import', 'clubs', $1, $2 FROM clubs`,
      ['Données transférées depuis la version autonome (sauvegarde locale)', JSON.stringify({ fichier: opts.fileName ?? null, tables: report.length })]);
    await client.query('COMMIT');
    // 7. Pièces jointes : écrites après validation de la copie, empreinte vérifiée
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const atts = (await pool.query('SELECT id, storage_name, sha256 FROM attachments')).rows;
    let files = 0; const problems: string[] = [];
    for (const a of atts) {
      const b = (await src.query('SELECT data FROM attachment_blobs WHERE storage_name=$1', [a.storage_name])).rows[0];
      if (!b) { problems.push(`pièce n°${a.id} absente de la sauvegarde`); continue; }
      const buf = Buffer.from(b.data);
      if (a.sha256 && crypto.createHash('sha256').update(buf).digest('hex') !== a.sha256) { problems.push(`pièce n°${a.id} : empreinte différente`); continue; }
      fs.writeFileSync(path.join(UPLOAD_DIR, a.storage_name), buf); files++;
    }
    return { report, demo, files, attachments: atts.length, problems };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const withDemo = args.includes('--avec-demo');
  if (!file || !fs.existsSync(file)) { console.error('Usage : npx tsx scripts/import-autonome.ts <club-cdg-sauvegarde-….tar.gz> [--avec-demo]'); process.exit(2); }
  log(`Ouverture de la sauvegarde ${file}…`);
  const src = await PGlite.create({ loadDataDir: new Blob([fs.readFileSync(file)]), parsers: { 20: (v: string) => Number(v), 1700: (v: string) => Number(v), 1082: (v: string) => v } as any });
  try {
    const r = await importAutonome(src, { withDemo, fileName: path.basename(file) });
    const lines = [
      `# Transfert de la version autonome — ${new Date().toISOString()}`, '', `Fichier : ${path.basename(file)}`, '',
      '| Table | Lignes (sauvegarde) | Lignes (serveur) | Contenu identique |', '|---|---:|---:|---|',
      ...r.report.filter((x) => x.source || x.cible).map((x) => `| ${x.table} | ${x.source} | ${x.cible} | ${x.identique ? 'oui' : 'NON'} |`), '',
      `Pièces jointes : ${r.files} / ${r.attachments} fichier(s) écrit(s) et vérifié(s).`, r.problems.length ? `Problèmes : ${r.problems.join(' ; ')}` : 'Aucun problème sur les pièces jointes.',
      r.demo ? `Club de démonstration (fictif) non transféré : ${r.demo}.` : '',
    ];
    const out = path.resolve(process.env.BACKUP_DIR || '../backups', `transfert-autonome-${Date.now()}.md`);
    fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, lines.join('\n'));
    log(lines.join('\n')); log(`\nRapport : ${out}`);
    if (r.problems.length) process.exitCode = 1;
  } catch (e: any) { console.error(`ÉCHEC : ${e?.message ?? e}`); process.exitCode = 1; }
  finally { await src.close(); await pool.end(); }
}

