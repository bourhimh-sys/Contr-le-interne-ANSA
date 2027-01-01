// Logo du club : enregistré dans la base (fonctionne hors ligne) ; lu une fois par version puis gardé en mémoire.
import { useEffect, useState } from 'react';
import { useApp } from './hooks';
import officialUrl from '../assets/logo-najah-souss-officiel.jpg';

/** Fichier officiel du logo, tel que fourni par le club (aucune retouche). */
export const OFFICIAL_LOGO_URL = officialUrl;
export const OFFICIAL_LOGO_SHA256 = '24e49c621e4eafae5104815fd05ef316e62da8193e896c4bedfaca436f1a0d01';

const cache = new Map<string, string>();
export function useClubLogo(): string | null {
  const { me } = useApp();
  const v: string | null = me?.club?.logo_version ?? null;
  const [url, setUrl] = useState<string | null>(v ? cache.get(v) ?? null : null);
  useEffect(() => {
    if (!v) { setUrl(null); return; }
    if (cache.has(v)) { setUrl(cache.get(v)!); return; }
    let alive = true;
    fetch('/api/club/logo', { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).then((b) => {
      if (!b || !alive) return; const u = URL.createObjectURL(b); cache.set(v, u); setUrl(u);
    }).catch(() => null);
    return () => { alive = false; };
  }, [v]);
  return url ?? (me?.club?.logo_url || null);
}
