// Sous-ensemble de node:crypto utilisé par l'application (SHA-256, aléas, UUID).
import { sha256 } from 'js-sha256';
import { Buffer } from 'buffer';

export function createHash(alg: string) {
  if (alg !== 'sha256') throw new Error(`Algorithme non disponible : ${alg}`);
  const h = sha256.create();
  return {
    update(d: any) { h.update(typeof d === 'string' ? d : new Uint8Array(d)); return this; },
    digest(enc?: string) { const b = Buffer.from(h.arrayBuffer()); return enc ? b.toString(enc as any) : b; },
  };
}
export function randomBytes(n: number) { return Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n))); }
export function randomUUID(): string {
  if (typeof globalThis.crypto.randomUUID === 'function') { try { return globalThis.crypto.randomUUID(); } catch { /* contexte non sécurisé */ } }
  const b = randomBytes(16); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export default { createHash, randomBytes, randomUUID };
