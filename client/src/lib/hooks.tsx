import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from 'react';
import { api } from './api';

export function useLoad<T = any>(fn: () => Promise<T>, deps: any[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const run = useCallback(() => {
    const id = ++seq.current;
    setLoading(true); setError(null);
    fn().then((d) => { if (id === seq.current) setData(d); }).catch((e) => { if (id === seq.current) setError(e); }).finally(() => { if (id === seq.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { data, error, loading, reload: run, setData };
}

// ------------------------------------------------------------ Session et contexte global
export interface Me { user: { id: number; club_id: number; email: string; full_name: string; role: string; access_until?: string | null }; role_label: string; permissions: string[]; club: any; restricted?: boolean; departments?: { id: number; name: string }[] | null }
// Droits portant sur tout le club : inopérants pour un utilisateur limité à un département (le serveur les refuse)
const CLUB_WIDE_PERMS = ['treasury.write', 'contracts.read', 'contracts.write', 'import.run', 'alerts.read', 'alerts.manage', 'alerts.rules', 'budget.write', 'budget.approve', 'kpi.target.propose', 'kpi.target.approve', 'audit.read', 'period.manage'];
interface Ctx {
  me: Me | null; refresh: () => Promise<void>; can: (p: string) => boolean;
  seasons: any[]; seasonId: number | null; setSeasonId: (id: number) => void; month: string; setMonth: (m: string) => void; season: any | null; reloadSeasons: () => void;
}
const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);

function safeGet(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* stockage indisponible */ } }

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [seasons, setSeasons] = useState<any[]>([]);
  const [seasonId, setSeasonIdState] = useState<number | null>(Number(safeGet('cdg.season')) || null);
  const [month, setMonthState] = useState<string>(safeGet('cdg.month') || new Date().toISOString().slice(0, 7) + '-01');

  const refresh = useCallback(async () => {
    try { setMe(await api.get<Me>('/auth/me')); } catch { setMe(null); }
  }, []);
  const reloadSeasons = useCallback(() => {
    api.get<any[]>('/seasons').then((s) => {
      setSeasons(s);
      setSeasonIdState((cur) => {
        if (cur && s.some((x) => x.id === cur)) return cur;
        const today = new Date().toISOString().slice(0, 10);
        return (s.find((x) => x.start_date <= today && x.end_date >= today) ?? s[0])?.id ?? null;
      });
    }).catch(() => setSeasons([]));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { if (!me) return; if (me.permissions.includes('dashboard.read')) reloadSeasons(); else setSeasons([]); }, [me, reloadSeasons]);
  useEffect(() => { const h = () => setMe(null); window.addEventListener('cdg:unauthorized', h); return () => window.removeEventListener('cdg:unauthorized', h); }, []);

  const season = seasons.find((s) => s.id === seasonId) ?? null;
  const value: Ctx = {
    me: me ?? null, refresh, can: (p) => !!me?.permissions.includes(p) && !(me?.restricted && CLUB_WIDE_PERMS.includes(p)),
    seasons, seasonId, season, reloadSeasons,
    setSeasonId: (id) => { setSeasonIdState(id); safeSet('cdg.season', String(id)); },
    month, setMonth: (m) => { setMonthState(m); safeSet('cdg.month', m); },
  };
  if (me === undefined) return <div className="flex h-screen items-center justify-center text-ink-500">Chargement…</div>;
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

// ------------------------------------------------------------ Notifications
type Toast = { id: number; text: string; tone: 'good' | 'bad' | 'info' };
const ToastCtx = createContext<(text: string, tone?: Toast['tone']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast['tone'] = 'good') => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, text, tone }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), tone === 'bad' ? 9000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex max-w-sm flex-col gap-2" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`rounded-lg border px-4 py-3 text-sm shadow-lg ${t.tone === 'bad' ? 'border-red-200 bg-red-50 text-red-900' : t.tone === 'info' ? 'border-sky-200 bg-sky-50 text-sky-900' : 'border-brand-200 bg-white text-ink-900'}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
