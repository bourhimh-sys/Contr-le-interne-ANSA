import { useEffect, useState } from 'react';
import { api } from './api';

// Référentiels partagés (catégories, départements, tiers...) avec cache court et invalidation explicite.
const cache = new Map<string, { at: number; p: Promise<any[]> }>();
const listeners = new Set<() => void>();
export function invalidateRefs(...keys: string[]) { for (const k of keys.length ? keys : [...cache.keys()]) cache.delete(k); listeners.forEach((l) => l()); }

function load(url: string): Promise<any[]> {
  const c = cache.get(url);
  if (c && Date.now() - c.at < 60_000) return c.p;
  const p = api.get<any[]>(url).catch(() => []);
  cache.set(url, { at: Date.now(), p });
  return p;
}

export function useRef_(url: string | null) {
  const [rows, setRows] = useState<any[]>([]);
  const [v, setV] = useState(0);
  useEffect(() => { const l = () => setV((x) => x + 1); listeners.add(l); return () => { listeners.delete(l); }; }, []);
  useEffect(() => { if (url) load(url).then(setRows); }, [url, v]);
  return rows;
}

export const opts = (rows: any[], labelKey = 'name', filter?: (r: any) => boolean) => rows.filter(filter ?? (() => true)).map((r) => ({ value: r.id, label: r[labelKey] }));
