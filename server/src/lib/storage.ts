// Stockage des pièces jointes (fichiers originaux) : disque côté serveur, IndexedDB dans la version autonome (via le shim fs).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || './storage/uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const sha256 = (buf: Uint8Array) => crypto.createHash('sha256').update(buf).digest('hex');

/** Enregistre le fichier et sa fiche ; renvoie la ligne attachments. `db` = client de transaction ou fonction q. */
export async function storeAttachment(db: { query: (sql: string, p: any[]) => Promise<{ rows: any[] }> }, clubId: number, userId: number | null, buf: Buffer, filename: string, mime: string) {
  const name = crypto.randomUUID();
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf, { mode: 0o600 });
  const r = await db.query('INSERT INTO attachments(club_id,filename,mime,size,storage_name,sha256,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,filename,mime,size,sha256,uploaded_at,storage_name',
    [clubId, path.basename(filename).slice(0, 200), mime, buf.length, name, sha256(buf), userId]);
  return r.rows[0];
}
export async function readAttachment(storageName: string): Promise<Buffer> { return fs.readFileSync(path.join(UPLOAD_DIR, storageName)); }

/** Supprime une pièce jointe (fiche + fichier) si plus aucune donnée n'y fait référence. Renvoie true si supprimée. */
export async function deleteAttachmentIfUnused(db: { query: (sql: string, p: any[]) => Promise<{ rows: any[] }> }, attachmentId: number | null | undefined): Promise<boolean> {
  if (!attachmentId) return false;
  const refs = (await db.query(`SELECT c.conrelid::regclass::text AS tbl, a.attname AS col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.contype='f' AND c.confrelid='attachments'::regclass`, [])).rows;
  for (const r of refs) if ((await db.query(`SELECT 1 FROM ${r.tbl} WHERE ${r.col}=$1 LIMIT 1`, [attachmentId])).rows.length) return false;
  const a = (await db.query('DELETE FROM attachments WHERE id=$1 RETURNING storage_name', [attachmentId])).rows[0];
  if (a) await removeStoredFile(db, a.storage_name);
  return !!a;
}
export async function removeStoredFile(_db: unknown, storageName: string) { try { fs.unlinkSync(path.join(UPLOAD_DIR, storageName)); } catch { /* déjà absent */ } }
