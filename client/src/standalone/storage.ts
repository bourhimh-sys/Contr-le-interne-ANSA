// Remplace server/src/lib/storage.ts : les fichiers originaux sont conservés dans la base locale (table attachment_blobs).
import { Buffer } from 'buffer';
import crypto from './shims/crypto';
import { one } from './db';

export const UPLOAD_DIR = '(base locale)';
export const sha256 = (buf: Uint8Array) => crypto.createHash('sha256').update(buf).digest('hex');
export async function storeAttachment(db: { query: (sql: string, p: any[]) => Promise<{ rows: any[] }> }, clubId: number, userId: number | null, buf: Uint8Array, filename: string, mime: string) {
  const name = crypto.randomUUID();
  await db.query('INSERT INTO attachment_blobs(storage_name,data) VALUES ($1,$2)', [name, new Uint8Array(buf)]);
  const r = await db.query('INSERT INTO attachments(club_id,filename,mime,size,storage_name,sha256,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,filename,mime,size,sha256,uploaded_at,storage_name',
    [clubId, String(filename).split(/[\\/]/).pop()!.slice(0, 200), mime, buf.length, name, sha256(buf), userId]);
  return r.rows[0];
}
export async function readAttachment(storageName: string): Promise<Buffer> {
  const r = await one<any>('SELECT data FROM attachment_blobs WHERE storage_name=$1', [storageName]);
  if (!r) throw new Error('Fichier introuvable dans la base locale.');
  return Buffer.from(r.data);
}

export async function deleteAttachmentIfUnused(db: { query: (sql: string, p: any[]) => Promise<{ rows: any[] }> }, attachmentId: number | null | undefined): Promise<boolean> {
  if (!attachmentId) return false;
  const refs = (await db.query(`SELECT c.conrelid::regclass::text AS tbl, a.attname AS col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.contype='f' AND c.confrelid='attachments'::regclass`, [])).rows;
  for (const r of refs) if ((await db.query(`SELECT 1 FROM ${r.tbl} WHERE ${r.col}=$1 LIMIT 1`, [attachmentId])).rows.length) return false;
  const a = (await db.query('DELETE FROM attachments WHERE id=$1 RETURNING storage_name', [attachmentId])).rows[0];
  if (a) await removeStoredFile(db, a.storage_name);
  return !!a;
}
export async function removeStoredFile(db: { query: (sql: string, p: any[]) => Promise<any> }, storageName: string) { await db.query('DELETE FROM attachment_blobs WHERE storage_name=$1', [storageName]); }
