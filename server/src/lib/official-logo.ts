// Logo officiel du club Najah Souss : fichier fourni par le club, utilisé tel quel (aucune retouche).
// Il s'affiche tant que le club n'a pas enregistré un autre logo ; jamais pour le club de démonstration.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OFFICIAL_LOGO_SHA256 = '24e49c621e4eafae5104815fd05ef316e62da8193e896c4bedfaca436f1a0d01';
let cache: Buffer | null | undefined;
export function officialLogo(): Buffer | null {
  if (cache !== undefined) return cache;
  try { cache = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/logo/najah-souss-officiel.jpg')); } catch { cache = null; }
  return cache;
}
