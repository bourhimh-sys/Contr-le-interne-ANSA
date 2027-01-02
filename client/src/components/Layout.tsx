import { ReactNode, useEffect, useMemo, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../lib/hooks';
import { useClubLogo } from '../lib/logo';
import { api } from '../lib/api';
import { cx, Select } from './ui';
import { monthLabel } from '../lib/format';
import { standalone } from '../lib/standalone';
import { OLD_TABS, STORE_TABS, storePath } from '../pages/store/tabs';

interface Item { to: string; label: string; perm: string; any?: string[]; icon: string; module?: string; end?: boolean; clubWide?: boolean }
const NAV: { title: string; items: Item[] }[] = [
  { title: 'Pilotage', items: [
    { to: '/', label: 'Tableau de bord', perm: 'dashboard.read', icon: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z' },
    { to: '/kpi', label: 'Indicateurs (KPI)', perm: 'kpi.read', icon: 'M4 19h16M7 16V9m5 7V5m5 11v-4' },
    { to: '/alertes', label: 'Alertes', perm: 'alerts.read', icon: 'M12 3l9 16H3L12 3zm0 6v4m0 3h.01', clubWide: true },
    { to: '/rapports', label: 'Rapports mensuels', perm: 'reports.read', icon: 'M7 3h7l5 5v13H7V3zm7 0v5h5M10 13h6m-6 4h6' },
    { to: '/etats', label: 'États PDF', perm: 'dashboard.read', icon: 'M6 3h9l4 4v14H6V3zm9 0v4h4M9 13h6m-6 3h6m-3 2v-7' },
  ] },
  { title: 'Finances', items: [
    { to: '/budget', label: 'Budget', perm: 'finance.read', icon: 'M4 6h16M4 12h16M4 18h10' },
    { to: '/recettes', label: 'Recettes et créances', perm: 'finance.read', icon: 'M12 19V5m-6 6l6-6 6 6' },
    { to: '/depenses', label: 'Dépenses et dettes', perm: 'finance.read', icon: 'M12 5v14m6-6l-6 6-6-6' },
    { to: '/tresorerie', label: 'Trésorerie', perm: 'finance.read', icon: 'M3 7h18v10H3V7zm4 5h.01M12 12a2 2 0 100 0', clubWide: true },
    { to: '/contrats', label: 'Contrats et engagements', perm: 'contracts.read', icon: 'M8 4h8l3 3v13H5V4h3zm1 7h6m-6 4h6', clubWide: true },
    { to: '/import', label: 'Importation', perm: 'import.run', icon: 'M12 3v12m-4-4l4 4 4-4M4 19h16', clubWide: true },
  ] },
  { title: 'Store', items: STORE_TABS.map((t) => ({ to: storePath(t.key), label: t.label, perm: 'store.read', any: t.any, icon: t.icon, end: !t.key })) },
  { title: 'Store : gestion complète', items: OLD_TABS.map((t) => ({ to: storePath(t.key), label: t.label, perm: 'store.read', any: t.any, icon: t.icon })) },
  { title: 'Management des risques', items: [
    { to: '/risques/tableau-de-bord', label: 'Tableau de bord des risques', perm: 'risk.read', icon: 'M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4zm0 6v4m0 3h.01' },
    { to: '/risques/cartographie', label: 'Cartographie des risques', perm: 'risk.read', icon: 'M4 4h5v5H4V4zm6 0h5v5h-5V4zm6 0h4v5h-4V4zM4 10h5v5H4v-5zm6 0h5v5h-5v-5zm6 0h4v5h-4v-5zM4 16h5v4H4v-4zm6 0h5v4h-5v-4zm6 0h4v4h-4v-4z' },
    { to: '/risques/registre', label: 'Registre des risques', perm: 'risk.read', icon: 'M5 4h14v16H5V4zm3 4h8M8 12h8m-8 4h5' },
    { to: '/risques/evaluation', label: 'Évaluation des risques', perm: 'risk.read', icon: 'M4 20h16M7 16l3-4 3 2 4-6' },
    { to: '/risques/traitement', label: 'Plans de traitement', perm: 'risk.read', icon: 'M9 11l2 2 4-4M4 6h16M4 12h3m-3 6h16' },
    { to: '/risques/kri', label: 'Indicateurs de risques (KRI)', perm: 'risk.read', icon: 'M4 19h16M6 15l4-4 3 3 5-6M18 8h-3m3 0v3' },
    { to: '/risques/incidents', label: 'Incidents et crises', perm: 'risk.read', icon: 'M12 2l2.5 6.5L21 9l-5 4.5L17.5 21 12 17l-5.5 4L8 13.5 3 9l6.5-.5L12 2z' },
    { to: '/risques/rapports', label: 'Rapports et historiques', perm: 'risk.read', icon: 'M7 3h7l5 5v13H7V3zm7 0v5h5M10 13h6m-6 4h6' },
  ] },
  { title: 'Activités', items: [
    { to: '/sport', label: 'Performance sportive', perm: 'sport.read', icon: 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 4l3 2-1 4h-4l-1-4 3-2z', module: 'sport', end: true },
    { to: '/sport/feuilles', label: 'Importation des feuilles de match', perm: 'sport.read', icon: 'M7 3h7l5 5v13H7V3zm7 0v5h5M12 11v6m-3-3l3 3 3-3', module: 'sport' },
    { to: '/ecole', label: 'École de loisirs', perm: 'school.read', icon: 'M5 20V9l7-5 7 5v11M9 20v-6h6v6M12 4v0' },
    { to: '/formation', label: 'Formation des jeunes', perm: 'youth.read', icon: 'M12 4l9 4-9 4-9-4 9-4zm-6 6v5c3 2 9 2 12 0v-5', module: 'formation' },
    { to: '/gouvernance', label: 'Gouvernance et actions', perm: 'governance.read', icon: 'M9 11l2 2 4-4M5 4h14v16H5V4z', module: 'gouvernance' },
  ] },
  { title: 'Documentation', items: [
    { to: '/archives', label: 'Archives et comptes rendus', perm: 'archives.read', icon: 'M4 7h16v13H4V7zm2-3h12v3H6V4zm3 8h6' },
  ] },
  { title: 'Administration', items: [
    { to: '/parametres', label: 'Paramètres', perm: 'dashboard.read', icon: 'M12 9a3 3 0 100 6 3 3 0 000-6zm8 3l2-1-2-4-2 1-2-1-1-2h-4l-1 2-2 1-2-1-2 4 2 1v2l-2 1 2 4 2-1 2 1 1 2h4l1-2 2-1 2 1 2-4-2-1v-2z' },
    { to: '/utilisateurs', label: 'Utilisateurs', perm: 'users.manage', icon: 'M16 11a4 4 0 10-8 0 4 4 0 008 0zM4 21c1-4 5-6 8-6s7 2 8 6' },
    { to: '/corbeille', label: 'Corbeille', perm: 'dashboard.read', icon: 'M4 7h16M9 7V4h6v3m-8 0l1 13h8l1-13M10 11v6m4-6v6', clubWide: true },
    { to: '/audit', label: "Journal d'audit", perm: 'audit.read', icon: 'M12 8v4l3 2M12 3a9 9 0 100 18 9 9 0 000-18z', clubWide: true },
    { to: '/sauvegarde', label: 'Sauvegarde locale', perm: 'dashboard.read', icon: 'M5 4h11l3 3v13H5V4zm3 0v5h7V4M8 14h8v6H8z', module: '__standalone' },
  ] },
];

function Icon({ d }: { d: string }) { return <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>; }

export function Layout({ children }: { children: ReactNode }) {
  const { me, can, refresh, seasons, seasonId, setSeasonId, month, setMonth, season } = useApp();
  const [open, setOpen] = useState(false);
  const loc = useLocation(); const nav = useNavigate();
  useEffect(() => setOpen(false), [loc.pathname]);
  const club = me!.club; const inStore = /^\/store(\/|$)/.test(loc.pathname);
  const months = useMemo(() => {
    if (!season) return [];
    const out: string[] = []; let [y, m] = season.start_date.slice(0, 7).split('-').map(Number);
    const [ey, em] = season.end_date.slice(0, 7).split('-').map(Number);
    while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, '0')}-01`); m++; if (m > 12) { m = 1; y++; } }
    return out;
  }, [season]);
  useEffect(() => {
    if (months.length && !months.includes(month)) {
      const today = new Date().toISOString().slice(0, 7) + '-01';
      setMonth(months.includes(today) ? today : months[months.length - 1] < today ? months[months.length - 1] : months[0]);
    }
  }, [months]); // eslint-disable-line

  const logo = useClubLogo();
  const logout = async () => { await api.post('/auth/logout'); await refresh(); nav('/'); };
  const sidebar = (
    <nav className="flex h-full flex-col bg-brand-900 text-brand-100" aria-label="Navigation principale">
      <div className="flex items-center gap-3 border-b border-white/10 px-4 py-4">
        {logo ? <img src={logo} alt={`Logo ${club.name}`} className="h-12 w-12 shrink-0 rounded-full object-cover ring-2 ring-white/40" /> :
          <div className="flex h-9 w-9 items-center justify-center rounded text-sm font-bold text-white" style={{ background: club.primary_color || '#226343' }}>{(club.short_name || club.name).slice(0, 3).toUpperCase()}</div>}
        <div className="min-w-0"><div className="truncate text-sm font-semibold text-white">{club.name}</div><div className="text-[11px] text-brand-200">Contrôle de gestion</div></div>
      </div>
      <div className="flex-1 overflow-y-auto px-2 py-3">
        {NAV.map((g) => {
          const items = g.items.filter((i) => can(i.perm) && (!i.any || i.any.some(can)) && !(me?.restricted && i.clubWide) && (i.module === '__standalone' ? standalone.enabled : !i.module || club.modules?.[i.module] !== false));
          if (!items.length) return null;
          return (
            <div key={g.title} className="mb-4">
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-brand-200/70">{g.title}</div>
              {items.map((i) => (
                <NavLink key={i.to} to={i.to} end={i.to === '/' || i.end} className={({ isActive }) => cx('flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm', isActive ? 'bg-white/10 font-medium text-white' : 'text-brand-100/90 hover:bg-white/5 hover:text-white')}>
                  <Icon d={i.icon} />{i.label}
                </NavLink>
              ))}
            </div>
          );
        })}
      </div>
      <div className="border-t border-white/10 px-4 py-3 text-xs">
        <div className="flex items-center gap-2.5">
          {logo && <img src={logo} alt="" aria-hidden="true" className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-white/40" />}
          <div className="min-w-0"><div className="truncate font-medium text-white">{me!.user.full_name}</div><div className="truncate text-brand-200">{me!.role_label}</div></div>
        </div>
        {me!.departments && <div className="truncate text-[11px] text-brand-200" title="Accès limité à ces départements">Périmètre : {me!.departments.map((d) => d.name).join(', ')}</div>}
        {me!.user.access_until && <div className="text-[11px] text-brand-200">Accès jusqu’au {me!.user.access_until.split('-').reverse().join('/')}</div>}
        <div className="mt-2 flex gap-3"><NavLink to="/compte" className="text-brand-200 underline-offset-2 hover:underline">Mon compte</NavLink><button onClick={logout} className="text-brand-200 underline-offset-2 hover:underline">Déconnexion</button></div>
      </div>
    </nav>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 lg:block">{sidebar}</aside>
      {open && <div className="fixed inset-0 z-40 lg:hidden"><div className="absolute inset-0 bg-ink-900/40" onClick={() => setOpen(false)} /><aside className="absolute inset-y-0 left-0 w-64">{sidebar}</aside></div>}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-60">
        {club.is_demo && <div className="bg-amber-100 px-4 py-1.5 text-center text-xs font-medium text-amber-900">Club de démonstration — toutes les données affichées sont fictives et séparées des données de production.</div>}
        <header className={cx('sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-stone-200 bg-white/95 px-3 py-2 backdrop-blur sm:px-6', inStore && 'lg:hidden')}>
          <button className="rounded p-2 text-ink-600 hover:bg-stone-100 lg:hidden" onClick={() => setOpen(true)} aria-label="Ouvrir le menu">☰</button>
          <div className="flex min-w-0 items-center gap-2 lg:hidden">
            {logo && <img src={logo} alt={`Logo ${club.name}`} className="h-8 w-8 shrink-0 rounded-full object-cover" />}
            <span className="truncate text-sm font-semibold text-ink-900">{club.name}</span>
          </div>
          {/* le Store a ses propres filtres de période : la saison et le mois n'y ont pas d'effet */}
          <div className={cx('ml-auto flex flex-wrap items-center gap-2', inStore && 'hidden')}>
            <label className="flex items-center gap-1.5 text-xs text-ink-500">Saison
              <Select className="h-8 w-28 py-1" value={seasonId ?? ''} onChange={(v) => setSeasonId(Number(v))} options={seasons.map((s) => ({ value: s.id, label: s.label }))} placeholder={seasons.length ? undefined : 'Aucune'} />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-ink-500">Mois
              <Select className="h-8 w-40 py-1" value={month} onChange={setMonth} options={months.map((m) => ({ value: m, label: monthLabel(m) }))} />
            </label>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-3 py-5 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
