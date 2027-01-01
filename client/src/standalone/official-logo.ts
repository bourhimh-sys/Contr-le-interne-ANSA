// Logo officiel embarqué dans le fichier HTML (remplace server/src/lib/official-logo.ts), fichier d'origine inchangé.
import { Buffer } from 'buffer';
import dataUrl from '../../../server/assets/logo/najah-souss-officiel.jpg?inline';
export const OFFICIAL_LOGO_SHA256 = '24e49c621e4eafae5104815fd05ef316e62da8193e896c4bedfaca436f1a0d01';
let cache: Buffer | null = null;
export function officialLogo(): Buffer | null { return (cache ??= Buffer.from(dataUrl.split(',')[1], 'base64')); }
