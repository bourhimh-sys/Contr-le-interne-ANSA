// Management des risques (ISO 31000:2018, COSO ERM 2017) : tableau de bord, cartographie, registre, évaluation,
// plans de traitement, KRI, incidents et crises, rapports et historiques. Toutes les données viennent de la base du club.
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, ApiError, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { Badge, Button, Card, Empty, ErrorBox, Field, Modal, PageHeader, Select, Spinner, Stat, Tabs, inputCls, useConfirm, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { DeleteLink } from '../lib/deletion';
import { useClubLogo } from '../lib/logo';
import { dfr, dtfr, mad, monthLabel, monthShort, num, todayISO } from '../lib/format';

type Meta = any;
const TABS = [
  { value: 'tableau-de-bord', label: 'Tableau de bord' }, { value: 'cartographie', label: 'Cartographie' }, { value: 'registre', label: 'Registre' },
  { value: 'evaluation', label: 'Évaluation' }, { value: 'traitement', label: 'Plans de traitement' }, { value: 'kri', label: 'KRI' },
  { value: 'incidents', label: 'Incidents et crises' }, { value: 'rapports', label: 'Rapports et historiques' },
];
const LEVEL_TONE: Record<string, any> = { faible: 'good', modere: 'warn', eleve: 'bad' };
const LEVEL_BG: Record<string, string> = { faible: 'bg-emerald-100 text-emerald-900', modere: 'bg-amber-100 text-amber-900', eleve: 'bg-red-200 text-red-900' };
const LEVEL_FILL: Record<string, string> = { faible: '#6fb58a', modere: '#e3b04b', eleve: '#c9553f' };
const ACT_STATUS: Record<string, string> = { planifiee: 'Planifiée', en_cours: 'En cours', realisee: 'Réalisée', abandonnee: 'Abandonnée' };
const INC_STATUS: Record<string, string> = { ouvert: 'Ouvert', en_cours: 'En cours', resolu: 'Résolu', clos: 'Clos' };
const PRIO: Record<string, string> = { haute: 'Haute', moyenne: 'Moyenne', basse: 'Basse' };
const KRI_TONE: Record<string, any> = { normal: 'good', alerte: 'warn', critique: 'bad', donnees_manquantes: 'neutral', seuils_non_definis: 'info' };
const FAMILY_KRI: Record<string, string> = { financier: 'Risques financiers', sportif: 'Risques sportifs', organisationnel: 'Risques organisationnels', commercial: 'Risques commerciaux et réputationnels' };

export const levelOf = (s: number | null | undefined, st: any) => (s == null ? null : s <= st.low_max ? 'faible' : s <= st.moderate_max ? 'modere' : 'eleve');
const sc = (p: any, i: any) => (p && i ? Number(p) * Number(i) : null);
function LevelBadge({ level, score, meta }: { level: string | null; score?: number | null; meta?: Meta }) {
  if (!level) return <Badge tone="neutral">Non évalué</Badge>;
  return <Badge tone={LEVEL_TONE[level]}>{meta?.levels?.[level] ?? level}{score != null ? ` · ${score}` : ''}</Badge>;
}
const kriFmt = (k: any, v: number | null | undefined) => (v == null ? '—' : `${num(v)}${k.unit === '%' ? ' %' : k.unit === 'MAD' ? ' MAD' : k.unit === 'jours' ? ' j' : ''}`);

// ------------------------------------------------------------ Page
export default function Risks() {
  const { tab = 'tableau-de-bord' } = useParams(); const nav = useNavigate();
  const meta = useLoad(() => api.get('/risks/meta'), []);
  const [openId, setOpenId] = useState<number | null>(null);
  const [form, setForm] = useState<null | { initial?: any; url?: string; title?: string; method?: 'post' | 'put'; note?: string }>(null);
  const [version, setVersion] = useState(0); const bump = () => setVersion((v) => v + 1);
  const logo = useClubLogo();
  if (meta.loading) return <Spinner />;
  if (meta.error) return <ErrorBox error={meta.error} onRetry={meta.reload} />;
  const M = meta.data;
  const ctx: Ctx = { meta: M, open: setOpenId, edit: (initial, opts = {}) => setForm({ initial, ...opts }), version, bump, reloadMeta: meta.reload };
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        {logo && <img src={logo} alt="" aria-hidden="true" className="h-11 w-11 rounded-full object-cover ring-1 ring-stone-200" />}
        <div className="min-w-0 flex-1"><h1 className="text-xl font-semibold tracking-tight text-ink-900">Management des risques</h1>
          <p className="mt-0.5 text-sm text-ink-500">Identifier, évaluer, traiter et surveiller les risques du club — démarche inspirée de l’ISO 31000:2018 et du COSO ERM 2017.</p></div>
      </div>
      <Tabs tabs={TABS} value={TABS.some((t) => t.value === tab) ? tab : 'tableau-de-bord'} onChange={(t) => nav(`/risques/${t}`)} />
      {M.restricted && <p className="mb-3 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">Accès limité à vos départements : seuls leurs risques et incidents sont affichés ; les KRI et les alertes, qui portent sur tout le club, ne sont pas accessibles.</p>}
      {tab === 'tableau-de-bord' && <DashboardTab ctx={ctx} />}
      {tab === 'cartographie' && <MapTab ctx={ctx} />}
      {tab === 'registre' && <RegisterTab ctx={ctx} />}
      {tab === 'evaluation' && <EvaluationTab ctx={ctx} />}
      {tab === 'traitement' && <TreatmentTab ctx={ctx} />}
      {tab === 'kri' && <KriTab ctx={ctx} />}
      {tab === 'incidents' && <IncidentsTab ctx={ctx} />}
      {tab === 'rapports' && <ReportsTab ctx={ctx} />}
      {openId && <RiskDetail ctx={ctx} id={openId} onClose={() => setOpenId(null)} />}
      {form && <RiskForm ctx={ctx} {...form} onClose={() => setForm(null)} onSaved={(r) => { setForm(null); bump(); if (r?.id) setOpenId(r.id); }} />}
    </>
  );
}
interface Ctx { meta: Meta; open: (id: number) => void; edit: (initial?: any, opts?: { url?: string; title?: string; method?: 'post' | 'put'; note?: string }) => void; version: number; bump: () => void; reloadMeta: () => void }

// ------------------------------------------------------------ Matrice 5 × 5 interactive
function Matrix({ cells, meta, selected, onSelect, compact }: { cells: Record<string, number[]>; meta: Meta; selected?: string | null; onSelect?: (k: string | null) => void; compact?: boolean }) {
  const st = meta.settings; const size = compact ? 'h-10 w-10 sm:h-11 sm:w-11' : 'h-12 w-12 sm:h-14 sm:w-14';
  return (
    <div className="overflow-x-auto">
      <div className="inline-flex items-stretch gap-2">
        <div className="flex flex-col items-center justify-center"><span className="-rotate-180 text-[11px] font-medium text-ink-500 [writing-mode:vertical-rl]">Probabilité</span></div>
        <div>
          {[5, 4, 3, 2, 1].map((p) => (
            <div key={p} className="flex items-center gap-1">
              <div className={cx('pr-1 text-right text-[11px] leading-tight text-ink-600', compact ? 'w-16' : 'w-24')}><b>{p}</b> · {meta.probability[p]}</div>
              {[1, 2, 3, 4, 5].map((i) => {
                const k = `${p}-${i}`; const n = cells[k]?.length ?? 0; const lvl = levelOf(p * i, st)!;
                return (
                  <button key={k} type="button" onClick={() => onSelect?.(selected === k ? null : k)} title={`Probabilité ${p} × impact ${i} = ${p * i} (${meta.levels[lvl]}) : ${n} risque(s)`}
                    className={cx('relative m-0.5 flex items-center justify-center rounded text-base font-semibold transition', size, LEVEL_BG[lvl], selected === k && 'ring-2 ring-ink-900 ring-offset-1', onSelect && 'hover:brightness-95')}>
                    <span className="absolute left-1 top-0.5 text-[9px] font-normal opacity-60">{p * i}</span>{n || ''}
                  </button>
                );
              })}
            </div>
          ))}
          <div className={cx('flex gap-1', compact ? 'pl-16' : 'pl-24')}>{[1, 2, 3, 4, 5].map((i) => <div key={i} className={cx('m-0.5 text-center text-[10px] leading-tight text-ink-600', compact ? 'w-10 sm:w-11' : 'w-12 sm:w-14')}><b>{i}</b><br />{meta.impact[i]}</div>)}</div>
          <div className={cx('text-center text-[11px] font-medium text-ink-500', compact ? 'pl-16' : 'pl-24')}>Impact</div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-ink-600">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-emerald-200" />Faible (1 à {st.low_max})</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-amber-200" />Modéré ({st.low_max + 1} à {st.moderate_max})</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-red-300" />Élevé ({st.moderate_max + 1} à 25)</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ Tableau de bord
function DashboardTab({ ctx }: { ctx: Ctx }) {
  const nav = useNavigate(); const [cat, setCat] = useState(''); const [kind, setKind] = useState<'residual' | 'inherent'>('residual');
  const d = useLoad(() => api.get('/risks/dashboard' + qs({ category_id: cat })), [cat, ctx.version]);
  const [cell, setCell] = useState<string | null>(null);
  if (d.loading || !d.data) return <Spinner />;
  const D = d.data; const M = ctx.meta;
  const cells = kind === 'residual' ? mergeResidual(D) : D.matrix.inherent;
  const inCell = cell ? D.risks.filter((r: any) => (cells[cell] ?? []).includes(r.id)) : [];
  const pie = ['eleve', 'modere', 'faible'].map((k) => ({ key: k, name: M.levels[k], value: D.counts[k] })).filter((x) => x.value > 0);
  const evo = D.evolution.map((e: any) => ({ ...e, label: monthShort(e.month) }));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Catégorie"><Select value={cat} onChange={setCat} placeholder="Toutes" options={M.categories.filter((c: any) => c.active).map((c: any) => ({ value: c.id, label: c.name }))} /></Field>
        <span className="pb-2 text-xs text-ink-500">Situation au {dfr(D.as_of)} · risques non archivés, hors clôturés</span>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
        <StatLink label="Risques identifiés" value={D.counts.total} onClick={() => nav('/risques/registre')} />
        <StatLink label="Élevés" value={D.counts.eleve} tone="bad" onClick={() => nav('/risques/registre?level=eleve')} />
        <StatLink label="Modérés" value={D.counts.modere} tone="warn" onClick={() => nav('/risques/registre?level=modere')} />
        <StatLink label="Faibles" value={D.counts.faible} tone="good" onClick={() => nav('/risques/registre?level=faible')} />
        <StatLink label="En cours de traitement" value={D.counts.en_traitement} onClick={() => nav('/risques/registre?status=en_traitement')} />
        <StatLink label="Maîtrisés" value={D.counts.maitrises} onClick={() => nav('/risques/registre?status=maitrise')} />
        <StatLink label="Actions en retard" value={D.counts.actions_retard} tone={D.counts.actions_retard ? 'bad' : undefined} onClick={() => nav('/risques/traitement?late=1')} />
        <StatLink label="Alertes actives" value={D.counts.alertes_actives} tone={D.counts.alertes_actives ? 'warn' : undefined} onClick={() => document.getElementById('notifs')?.scrollIntoView({ behavior: 'smooth' })} />
      </div>
      {D.counts.non_evalue > 0 && <p className="text-xs text-amber-800">{D.counts.non_evalue} risque(s) non encore évalué(s) : ils ne figurent ni dans la matrice ni dans les niveaux. <button className="underline" onClick={() => nav('/risques/evaluation')}>Les évaluer</button></p>}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2" title="Matrice de criticité" actions={<div className="flex rounded-md border border-stone-200 text-xs">
          {(['residual', 'inherent'] as const).map((k) => <button key={k} className={cx('px-2 py-1', kind === k ? 'bg-brand-900 text-white' : 'text-ink-600')} onClick={() => { setKind(k); setCell(null); }}>{k === 'residual' ? 'Actuel (résiduel)' : 'Inhérent'}</button>)}</div>}>
          <Matrix cells={cells} meta={M} selected={cell} onSelect={setCell} compact />
          {cell && <div className="mt-3 border-t border-stone-100 pt-2 text-sm">
            <div className="mb-1 text-xs text-ink-500">Case probabilité {cell.split('-')[0]} × impact {cell.split('-')[1]}</div>
            {inCell.length ? <ul className="space-y-1">{inCell.map((r: any) => <li key={r.id}><button className="text-left text-brand-800 hover:underline" onClick={() => ctx.open(r.id)}>{r.code} — {r.title}</button></li>)}</ul> : <span className="text-ink-500">Aucun risque dans cette case.</span>}
          </div>}
          {kind === 'residual' && <p className="mt-2 text-[11px] text-ink-500">Position actuelle : risque résiduel s’il est évalué, sinon risque inhérent.</p>}
        </Card>
        <Card className="xl:col-span-3" title="Répartition des risques par catégorie" actions={<span className="text-[11px] text-ink-500">Cliquez sur une barre pour ouvrir le registre filtré</span>}>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={D.by_category.filter((c: any) => c.total)} layout="vertical" margin={{ left: 8, right: 12 }}>
              <CartesianGrid horizontal={false} stroke="#ece9e4" /><XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
              <YAxis type="category" dataKey="name" width={170} tick={{ fontSize: 10 }} tickFormatter={(v: string) => v.replace('Risques ', '').replace(/^liés aux /, '')} />
              <Tooltip /><Legend wrapperStyle={{ fontSize: 11 }} />
              {(['eleve', 'modere', 'faible', 'non_evalue'] as const).map((k) => (
                <Bar key={k} dataKey={k} stackId="a" name={k === 'non_evalue' ? 'Non évalué' : M.levels[k]} fill={k === 'non_evalue' ? '#c8ccc9' : LEVEL_FILL[k]} cursor="pointer" isAnimationActive={false}
                  onClick={(e: any) => nav(`/risques/registre?category_id=${e.payload?.id ?? e.id}${k !== 'non_evalue' ? `&level=${k}` : '&level=non_evalue'}`)} />
              ))}
            </BarChart>
          </ResponsiveContainer>
          {!D.by_category.some((c: any) => c.total) && <Empty>Aucun risque enregistré.</Empty>}
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Évolution mensuelle de la criticité">
          {evo.some((e: any) => e.risques_evalues) ? (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={evo} margin={{ left: 0, right: 12, top: 6 }}>
                <CartesianGrid stroke="#ece9e4" vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis yAxisId="l" domain={[0, 25]} tick={{ fontSize: 11 }} width={30} /><YAxis yAxisId="r" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} width={30} />
                <Tooltip formatter={(v: any, n: any) => (v == null ? 'Données manquantes' : n === 'Criticité moyenne' ? `${num(v, 1)} / 25` : v)} labelFormatter={(_l: any, p: any) => (p?.[0] ? monthLabel(p[0].payload.month) : '')} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line yAxisId="l" dataKey="criticite_moyenne" name="Criticité moyenne" stroke="#1a4f36" strokeWidth={2} connectNulls={false} isAnimationActive={false} />
                <Line yAxisId="r" dataKey="risques_eleves" name="Risques élevés" stroke="#c9553f" strokeDasharray="4 3" isAnimationActive={false} />
                <Line yAxisId="r" dataKey="risques_evalues" name="Risques évalués" stroke="#9aa5a0" isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          ) : <Empty>Données manquantes : aucune évaluation enregistrée sur les douze derniers mois.</Empty>}
          <p className="mt-1 text-[11px] text-ink-500">Calculée à partir de l’historique des évaluations : chaque risque compte pour sa dernière évaluation connue à la fin du mois.</p>
        </Card>
        <Card title="Répartition par niveau">
          {pie.length ? <ResponsiveContainer width="100%" height={240}>
            <PieChart><Pie data={pie} dataKey="value" nameKey="name" innerRadius={50} outerRadius={85} paddingAngle={2} isAnimationActive={false} cursor="pointer" onClick={(e: any) => nav(`/risques/registre?level=${e.payload?.key ?? e.key}`)}>
              {pie.map((p) => <Cell key={p.key} fill={LEVEL_FILL[p.key]} />)}</Pie><Tooltip /><Legend wrapperStyle={{ fontSize: 11 }} /></PieChart>
          </ResponsiveContainer> : <Empty>Aucun risque évalué.</Empty>}
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Cinq risques prioritaires" pad={false}>
          {D.top5.length ? <ul className="divide-y divide-stone-100">{D.top5.map((r: any, i: number) => (
            <li key={r.id}><button className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-stone-50" onClick={() => ctx.open(r.id)}>
              <span className="w-5 text-sm font-semibold text-ink-400">{i + 1}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{r.title}</span><span className="text-xs text-ink-500">{r.code} · {r.owner ?? '—'} · {M.statuses[r.status]}</span></span>
              <LevelBadge level={r.current_level} score={r.current_score} meta={M} /></button></li>))}</ul> : <p className="px-4 py-3 text-sm text-ink-500">Aucun risque évalué.</p>}
        </Card>
        <Card title="Actions correctives en retard" pad={false}>
          {D.late_actions.length ? <ul className="divide-y divide-stone-100">{D.late_actions.slice(0, 8).map((a: any) => (
            <li key={a.id}><button className="w-full px-4 py-2 text-left hover:bg-stone-50" onClick={() => ctx.open(a.risk_id)}>
              <span className="block text-sm font-medium">{a.title}</span><span className="text-xs text-red-700">Échéance {dfr(a.due_date)} · {a.responsible} · {a.risk_code}</span></button></li>))}</ul>
            : <p className="px-4 py-3 text-sm text-ink-500">Aucune action en retard.</p>}
        </Card>
      </div>
      <div id="notifs"><Notifications list={D.notifications} ctx={ctx} /></div>
    </div>
  );
}
function mergeResidual(D: any) {
  // position actuelle : case résiduelle si évaluée, sinon inhérente
  const out: Record<string, number[]> = {}; const inRes = new Set(Object.values(D.matrix.residual).flat() as number[]);
  for (const [k, ids] of Object.entries(D.matrix.residual) as [string, number[]][]) out[k] = [...ids];
  for (const [k, ids] of Object.entries(D.matrix.inherent) as [string, number[]][]) for (const id of ids) if (!inRes.has(id)) (out[k] ??= []).push(id);
  return out;
}
function StatLink({ label, value, tone, onClick }: { label: string; value: number; tone?: 'bad' | 'warn' | 'good'; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className="rounded-lg border border-stone-200 bg-white p-3 text-left shadow-sm transition hover:border-brand-300">
      <div className="text-[11px] font-medium uppercase tracking-wide text-ink-500">{label}</div>
      <div className={cx('mt-1 text-2xl font-semibold tabular-nums', tone === 'bad' ? 'text-red-700' : tone === 'warn' ? 'text-amber-700' : tone === 'good' ? 'text-emerald-700' : 'text-ink-900')}>{value}</div>
    </button>
  );
}
function Notifications({ list, ctx }: { list: any[]; ctx: Ctx }) {
  const nav = useNavigate();
  const go = (n: any) => { if (n.risk_id) ctx.open(n.risk_id); else if (n.kri_id) nav('/risques/kri'); else if (n.incident_id) nav(`/risques/incidents?id=${n.incident_id}`); else if (n.kind === 'alertes_a_examiner') nav('/risques/evaluation'); };
  return (
    <Card title={`Notifications (${list.length})`} pad={false}>
      {list.length ? <ul className="divide-y divide-stone-100">{list.map((n, i) => (
        <li key={i}><button className="flex w-full items-start gap-3 px-4 py-2 text-left hover:bg-stone-50" onClick={() => go(n)}>
          <span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.severity === 'haute' ? 'bg-red-600' : n.severity === 'moyenne' ? 'bg-amber-500' : 'bg-sky-500')} />
          <span className="min-w-0"><span className="block text-sm font-medium">{n.title}</span><span className="block text-xs text-ink-500">{n.detail}</span></span></button></li>))}</ul>
        : <p className="px-4 py-3 text-sm text-ink-500">Aucune notification.</p>}
    </Card>
  );
}

// ------------------------------------------------------------ Filtres partagés (cartographie, registre)
function useRiskFilters() {
  const [sp, setSp] = useSearchParams();
  const f = { category_id: sp.get('category_id') ?? '', level: sp.get('level') ?? '', owner_user_id: sp.get('owner_user_id') ?? '', status: sp.get('status') ?? '', from: sp.get('from') ?? '', to: sp.get('to') ?? '', strategic: sp.get('strategic') ?? '', archived: sp.get('archived') ?? '', family: sp.get('family') ?? '' };
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };
  return { f, set, clear: () => setSp(new URLSearchParams(), { replace: true }) };
}
function Filters({ meta, f, set, clear, extra }: { meta: Meta; f: any; set: (k: string, v: string) => void; clear: () => void; extra?: ReactNode }) {
  const { me } = useApp();
  return (
    <div className="mb-3 flex flex-wrap items-end gap-2">
      <Field label="Catégorie"><Select className="w-48" value={f.category_id} onChange={(v) => set('category_id', v)} placeholder="Toutes" options={meta.categories.map((c: any) => ({ value: c.id, label: c.name }))} /></Field>
      <Field label="Criticité"><Select className="w-36" value={f.level} onChange={(v) => set('level', v)} placeholder="Tous niveaux" options={[...Object.entries(meta.levels).map(([value, label]) => ({ value, label: label as string })), { value: 'non_evalue', label: 'Non évalué' }]} /></Field>
      <Field label="Responsable"><Select className="w-40" value={f.owner_user_id} onChange={(v) => set('owner_user_id', v)} placeholder="Tous" options={meta.users.map((u: any) => ({ value: u.id, label: u.full_name }))} /></Field>
      <Field label="Statut"><Select className="w-44" value={f.status} onChange={(v) => set('status', v)} placeholder="Tous" options={Object.entries(meta.statuses).map(([value, label]) => ({ value, label: label as string }))} /></Field>
      <Field label="Identifié du"><input type="date" className={cx(inputCls, 'w-36')} value={f.from} onChange={(e) => set('from', e.target.value)} /></Field>
      <Field label="au"><input type="date" className={cx(inputCls, 'w-36')} value={f.to} onChange={(e) => set('to', e.target.value)} /></Field>
      <label className="flex items-center gap-1.5 pb-2 text-xs"><input type="checkbox" checked={f.strategic === '1'} onChange={(e) => set('strategic', e.target.checked ? '1' : '')} />Stratégiques (comité directeur)</label>
      {meta.my_families && <label className="flex items-center gap-1.5 pb-2 text-xs" title="Domaines suivis par votre profil"><input type="checkbox" checked={!!f.family} onChange={(e) => set('family', e.target.checked ? meta.my_families.join(',') : '')} />Mon domaine ({meta.my_families.map((x: string) => meta.families[x]).join(', ')})</label>}
      {extra}
      <button className="pb-2 text-xs text-brand-700 underline" onClick={clear}>Effacer les filtres</button>
      {me?.restricted && <span className="pb-2 text-[11px] text-ink-500">Limité à vos départements</span>}
    </div>
  );
}
function useRisks(f: any, version: number) {
  return useLoad(() => api.get<any[]>('/risks' + qs({ category_id: f.category_id, level: f.level, owner_user_id: f.owner_user_id, status: f.status, from: f.from, to: f.to, strategic: f.strategic, archived: f.archived, family: f.family })), [JSON.stringify(f), version]);
}

// ------------------------------------------------------------ Cartographie
function MapTab({ ctx }: { ctx: Ctx }) {
  const { f, set, clear } = useRiskFilters(); const list = useRisks(f, ctx.version); const M = ctx.meta;
  const [kind, setKind] = useState<'inherent' | 'residual' | 'current'>('current'); const [cell, setCell] = useState<string | null>(null);
  const rows = (list.data ?? []).filter((r) => r.status !== 'cloture');
  const cells = useMemo(() => {
    const out: Record<string, number[]> = {};
    for (const r of rows) {
      const p = kind === 'inherent' ? r.inherent_probability : kind === 'residual' ? r.residual_probability : r.residual_probability ?? r.inherent_probability;
      const i = kind === 'inherent' ? r.inherent_impact : kind === 'residual' ? r.residual_impact : r.residual_impact ?? r.inherent_impact;
      if (p) (out[`${p}-${i}`] ??= []).push(r.id);
    }
    return out;
  }, [list.data, kind]);
  const shown = cell ? rows.filter((r) => (cells[cell] ?? []).includes(r.id)) : rows;
  const byCat = M.categories.filter((c: any) => c.active).map((c: any) => { const rs = rows.filter((r) => r.categories.some((x: any) => x.id === c.id)); return { c, rs, n: (l: string | null) => rs.filter((r) => r.current_level === l).length }; });
  return (
    <>
      <Filters meta={M} f={f} set={set} clear={clear} />
      {list.loading ? <Spinner /> : <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2" title="Matrice de criticité 5 × 5" actions={<Select className="w-44" value={kind} onChange={(v) => { setKind(v as any); setCell(null); }} options={[{ value: 'current', label: 'Position actuelle' }, { value: 'inherent', label: 'Risque inhérent' }, { value: 'residual', label: 'Risque résiduel' }]} />}>
          <Matrix cells={cells} meta={M} selected={cell} onSelect={setCell} />
          <p className="mt-2 text-[11px] text-ink-500">{kind === 'inherent' ? 'Avant les mesures de maîtrise.' : kind === 'residual' ? 'Après les mesures de traitement (risques dont le résiduel est évalué).' : 'Résiduel s’il est évalué, sinon inhérent.'} Cliquez sur une case pour filtrer la liste.</p>
        </Card>
        <Card className="xl:col-span-3" title="Cartographie par catégorie" pad={false}>
          <div className="overflow-x-auto"><table className="min-w-full text-sm">
            <thead className="bg-stone-50 text-left text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5">Catégorie</th><th className="px-2 text-center">Élevé</th><th className="px-2 text-center">Modéré</th><th className="px-2 text-center">Faible</th><th className="px-2 text-center">Non évalué</th><th className="px-2 text-center">Total</th></tr></thead>
            <tbody className="divide-y divide-stone-100">{byCat.map(({ c, rs, n }: any) => (
              <tr key={c.id} className="cursor-pointer hover:bg-stone-50" onClick={() => set('category_id', String(c.id))}>
                <td className="px-3 py-1.5">{c.name}</td>
                {(['eleve', 'modere', 'faible'] as const).map((l) => <td key={l} className="px-2 text-center">{n(l) ? <span className={cx('inline-block min-w-6 rounded px-1.5 py-0.5 text-xs font-semibold', LEVEL_BG[l])}>{n(l)}</span> : <span className="text-ink-300">·</span>}</td>)}
                <td className="px-2 text-center text-ink-500">{n(null) || '·'}</td><td className="px-2 text-center font-medium">{rs.length}</td>
              </tr>))}</tbody>
          </table></div>
        </Card>
        <div className="xl:col-span-5"><RiskTable rows={shown} ctx={ctx} title={cell ? `Risques de la case ${cell.replace('-', ' × ')} (${shown.length})` : `Risques (${shown.length})`} onReload={list.reload} /></div>
      </div>}
    </>
  );
}

// ------------------------------------------------------------ Registre
function RiskTable({ rows, ctx, title, toolbar, onReload }: { rows: any[]; ctx: Ctx; title?: string; toolbar?: ReactNode; onReload?: () => void }) {
  const M = ctx.meta;
  return (
    <DataTable rows={rows} onRowClick={(r) => ctx.open(r.id)} empty="Aucun risque ne correspond." toolbar={<>{title && <span className="mr-auto text-sm font-medium text-ink-700">{title}</span>}{toolbar}</>}
      columns={[
        { key: 'code', label: 'N°', className: 'whitespace-nowrap' },
        { key: 'title', label: 'Risque', render: (r) => <span><span className="font-medium">{r.title}</span>{r.is_strategic && <Badge tone="info">Stratégique</Badge>}{r.archived_at && <Badge tone="neutral">Archivé</Badge>}</span>, searchValue: (r) => `${r.code} ${r.title} ${r.description ?? ''}` },
        { key: 'categories', label: 'Catégories', hideOnMobile: true, render: (r) => r.categories.map((c: any) => c.code).join(', '), sortValue: (r) => r.categories[0]?.code ?? '' },
        { key: 'owner', label: 'Responsable', hideOnMobile: true },
        { key: 'inherent_score', label: 'Inhérent', align: 'center', render: (r) => <LevelBadge level={r.inherent_level} score={r.inherent_score} meta={M} /> },
        { key: 'residual_score', label: 'Résiduel', align: 'center', render: (r) => (r.residual_score == null ? '—' : <LevelBadge level={r.residual_level} score={r.residual_score} meta={M} />) },
        { key: 'status', label: 'Statut', render: (r) => M.statuses[r.status] },
        { key: 'actions_open', label: 'Actions', align: 'center', hideOnMobile: true, render: (r) => (r.actions_total ? <span className={r.actions_late ? 'text-red-700' : ''}>{r.actions_open}/{r.actions_total}{r.actions_late ? ` · ${r.actions_late} en retard` : ''}</span> : '—') },
        { key: 'next_review_on', label: 'Prochaine évaluation', hideOnMobile: true, render: (r) => <span className={r.next_review_on && r.next_review_on <= todayISO() && !r.closed ? 'font-medium text-amber-700' : ''}>{dfr(r.next_review_on)}</span> },
      ]} deletable={onReload ? { entity: 'risks', onDone: onReload } : undefined} />
  );
}
function RegisterTab({ ctx }: { ctx: Ctx }) {
  const { can } = useApp(); const toast = useToast();
  const { f, set, clear } = useRiskFilters(); const list = useRisks(f, ctx.version);
  return (
    <>
      <Filters meta={ctx.meta} f={f} set={set} clear={clear} extra={<label className="flex items-center gap-1.5 pb-2 text-xs"><input type="checkbox" checked={f.archived === '1'} onChange={(e) => set('archived', e.target.checked ? '1' : '')} />Archivés</label>} />
      {list.loading ? <Spinner /> : list.error ? <ErrorBox error={list.error} /> :
        <RiskTable rows={list.data ?? []} ctx={ctx} onReload={list.reload} title={`${(list.data ?? []).length} risque(s)`}
          toolbar={<>
            <Button onClick={() => downloadBlob('/api/risks/export.xlsx').catch((e) => toast(errorText(e), 'bad'))}>Export Excel</Button>
            {can('risk.write') && <Button variant="primary" onClick={() => ctx.edit()}>Nouveau risque</Button>}</>} />}
    </>
  );
}

// ------------------------------------------------------------ Formulaire de risque (création, modification, alerte → risque, incident → risque)
function RiskForm({ ctx, initial, url, title, method, note, onClose, onSaved }: { ctx: Ctx; initial?: any; url?: string; title?: string; method?: 'post' | 'put'; note?: string; onClose: () => void; onSaved: (r: any) => void }) {
  const M = ctx.meta; const { me, can } = useApp(); const editing = !!initial?.id && !url;
  const [v, setV] = useState<any>(() => {
    const base: any = {
      title: '', description: '', subcategory: '', origin: 'interne', causes: '', consequences: '', strategic_objective: '', is_strategic: false, identified_on: todayISO(),
      owner_user_id: '', owner_name: '', department_id: M.restricted && M.departments.length === 1 ? M.departments[0].id : '', category_ids: [], primary_category_id: '',
      inherent_probability: '', inherent_impact: '', existing_controls: '', proposed_measures: '', residual_probability: '', residual_impact: '', treatment_strategy: '', next_review_on: '', status: '', assessment_comment: '',
    };
    for (const [k, x] of Object.entries(initial ?? {})) if (k in base) base[k] = x ?? '';
    base.category_ids = initial?.categories ? initial.categories.map((c: any) => c.id) : initial?.category_ids ?? [];
    base.primary_category_id = initial?.categories ? initial.categories.find((c: any) => c.primary)?.id ?? '' : initial?.primary_category_id ?? '';
    base.identified_on = String(initial?.identified_on ?? todayISO()).slice(0, 10);
    base.next_review_on = initial?.next_review_on ? String(initial.next_review_on).slice(0, 10) : '';
    return base;
  });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const up = (k: string, x: any) => setV((o: any) => ({ ...o, [k]: x }));
  const inh = sc(v.inherent_probability, v.inherent_impact), res = sc(v.residual_probability, v.residual_impact);
  const st = M.settings;
  const toggleCat = (id: number) => setV((o: any) => { const has = o.category_ids.includes(id); const ids = has ? o.category_ids.filter((x: number) => x !== id) : [...o.category_ids, id]; return { ...o, category_ids: ids, primary_category_id: ids.includes(Number(o.primary_category_id)) ? o.primary_category_id : ids[0] ?? '' }; });
  const save = async () => {
    setErr(null); setBusy(true);
    const n = (x: any) => (x === '' || x == null ? null : Number(x)); const s = (x: any) => (x === '' || x == null ? null : String(x).trim() || null);
    const body: any = {
      title: v.title.trim(), description: s(v.description), subcategory: s(v.subcategory), origin: v.origin, causes: s(v.causes), consequences: s(v.consequences), strategic_objective: s(v.strategic_objective), is_strategic: !!v.is_strategic,
      identified_on: v.identified_on, owner_user_id: n(v.owner_user_id), owner_name: s(v.owner_name), department_id: n(v.department_id), category_ids: v.category_ids.map(Number), primary_category_id: n(v.primary_category_id),
      inherent_probability: n(v.inherent_probability), inherent_impact: n(v.inherent_impact), existing_controls: s(v.existing_controls), proposed_measures: s(v.proposed_measures),
      residual_probability: n(v.residual_probability), residual_impact: n(v.residual_impact), treatment_strategy: s(v.treatment_strategy), next_review_on: s(v.next_review_on), assessment_comment: s(v.assessment_comment),
    };
    if (v.status) body.status = v.status;
    try {
      const r = url ? await (method === 'put' ? api.put(url, body) : api.post(url, body)) : editing ? await api.put(`/risks/item/${initial.id}`, body) : await api.post('/risks', body);
      onSaved(r);
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const PI = (k: 'probability' | 'impact', name: string) => <Select value={v[name]} onChange={(x) => up(name, x)} placeholder="—" options={[1, 2, 3, 4, 5].map((i) => ({ value: i, label: `${i} · ${M[k][i]}` }))} />;
  return (
    <Modal open wide onClose={onClose} title={title ?? (editing ? `Modifier ${initial.code}` : 'Nouveau risque')}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={busy || v.title.trim().length < 3 || !v.category_ids.length} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer'}</Button></>}>
      <div className="space-y-4 text-sm">
        {note && <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sky-900">{note}</p>}
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-900" role="alert">{err}</div>}
        <Section title="Identification">
          <Field label="Intitulé du risque *" className="sm:col-span-2"><input className={inputCls} value={v.title} onChange={(e) => up('title', e.target.value)} /></Field>
          <Field label="Description détaillée" className="sm:col-span-2"><textarea rows={3} className={inputCls} value={v.description} onChange={(e) => up('description', e.target.value)} /></Field>
          <div className="sm:col-span-2"><div className="mb-1 text-xs font-medium text-ink-700">Catégories * <span className="font-normal text-ink-500">(une ou plusieurs ; cochez la principale avec le bouton rond)</span></div>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">{M.categories.filter((c: any) => c.active || v.category_ids.includes(c.id)).map((c: any) => (
              <div key={c.id} className="flex items-center gap-2 rounded border border-stone-200 px-2 py-1">
                <input type="checkbox" checked={v.category_ids.includes(c.id)} onChange={() => toggleCat(c.id)} aria-label={c.name} />
                <span className="flex-1 text-xs">{c.name}</span>
                {v.category_ids.includes(c.id) && <label className="flex items-center gap-1 text-[11px] text-ink-500"><input type="radio" name="primary" checked={Number(v.primary_category_id) === c.id} onChange={() => up('primary_category_id', c.id)} />principale</label>}
              </div>))}</div></div>
          <Field label="Sous-catégorie"><input className={inputCls} value={v.subcategory} onChange={(e) => up('subcategory', e.target.value)} placeholder="ex. Sponsoring" /></Field>
          <Field label="Origine"><Select value={v.origin} onChange={(x) => up('origin', x)} options={[{ value: 'interne', label: 'Interne' }, { value: 'externe', label: 'Externe' }]} /></Field>
          <Field label="Causes potentielles"><textarea rows={2} className={inputCls} value={v.causes} onChange={(e) => up('causes', e.target.value)} /></Field>
          <Field label="Conséquences possibles"><textarea rows={2} className={inputCls} value={v.consequences} onChange={(e) => up('consequences', e.target.value)} /></Field>
          <Field label="Objectif stratégique concerné"><input className={inputCls} value={v.strategic_objective} onChange={(e) => up('strategic_objective', e.target.value)} /></Field>
          <label className="flex items-center gap-2 pt-5 text-xs"><input type="checkbox" checked={!!v.is_strategic} onChange={(e) => up('is_strategic', e.target.checked)} />Risque stratégique (suivi par le comité directeur)</label>
          <Field label="Date d’identification"><input type="date" className={inputCls} value={v.identified_on} onChange={(e) => up('identified_on', e.target.value)} /></Field>
          <Field label="Département" help={M.restricted ? 'Obligatoire : l’un de vos départements.' : undefined}><Select value={v.department_id} onChange={(x) => up('department_id', x)} placeholder={M.restricted ? '— Choisir —' : 'Tout le club'} options={M.departments.map((d: any) => ({ value: d.id, label: d.name }))} /></Field>
          <Field label="Responsable du risque (utilisateur)"><Select value={v.owner_user_id} onChange={(x) => up('owner_user_id', x)} placeholder="—" options={M.users.map((u: any) => ({ value: u.id, label: u.full_name }))} /></Field>
          <Field label="ou fonction / personne" help="Si le responsable n’a pas de compte"><input className={inputCls} value={v.owner_name} onChange={(e) => up('owner_name', e.target.value)} placeholder="ex. Trésorier" /></Field>
        </Section>
        <Section title="Évaluation du risque inhérent (avant mesures de maîtrise)">
          <Field label="Probabilité d’occurrence">{PI('probability', 'inherent_probability')}</Field>
          <Field label="Impact">{PI('impact', 'inherent_impact')}</Field>
          <div className="sm:col-span-2"><ScoreLine score={inh} st={st} meta={M} label="Criticité inhérente" /></div>
          <Field label="Mesures de prévention existantes" className="sm:col-span-2"><textarea rows={2} className={inputCls} value={v.existing_controls} onChange={(e) => up('existing_controls', e.target.value)} /></Field>
        </Section>
        <Section title="Traitement et risque résiduel (après mesures)">
          <Field label="Mesures correctives proposées" className="sm:col-span-2"><textarea rows={2} className={inputCls} value={v.proposed_measures} onChange={(e) => up('proposed_measures', e.target.value)} /></Field>
          <Field label="Stratégie de traitement"><Select value={v.treatment_strategy} onChange={(x) => up('treatment_strategy', x)} placeholder="—" options={Object.entries(M.strategies).map(([value, label]) => ({ value, label: label as string }))} /></Field>
          <div />
          <Field label="Probabilité résiduelle">{PI('probability', 'residual_probability')}</Field>
          <Field label="Impact résiduel">{PI('impact', 'residual_impact')}</Field>
          <div className="sm:col-span-2"><ScoreLine score={res} st={st} meta={M} label="Criticité résiduelle" />{inh != null && res != null && res > inh && <p className="text-xs text-red-700">Le résiduel ne peut pas dépasser l’inhérent ({inh}).</p>}</div>
        </Section>
        <Section title="Suivi">
          <Field label="Statut"><Select value={v.status} onChange={(x) => up('status', x)} placeholder={editing ? undefined : 'Automatique'} options={Object.entries(M.statuses).filter(([k]) => k !== 'cloture' || can('risk.validate')).map(([value, label]) => ({ value, label: label as string }))} /></Field>
          <Field label="Date de prochaine évaluation" help={!v.next_review_on && inh ? `Par défaut : ${st.review_months} mois après l’évaluation` : undefined}><input type="date" className={inputCls} value={v.next_review_on} onChange={(e) => up('next_review_on', e.target.value)} /></Field>
          {editing && <Field label="Commentaire (consigné dans l’historique si l’évaluation change)" className="sm:col-span-2"><input className={inputCls} value={v.assessment_comment} onChange={(e) => up('assessment_comment', e.target.value)} /></Field>}
        </Section>
        <p className="text-[11px] text-ink-500">Enregistré par {me?.user.full_name}. Chaque création et modification est inscrite au journal (utilisateur, date et heure, ancienne et nouvelle valeur).</p>
      </div>
    </Modal>
  );
}
function Section({ title, children }: { title: string; children: ReactNode }) {
  return <fieldset className="rounded-md border border-stone-200 p-3"><legend className="px-1 text-xs font-semibold uppercase tracking-wide text-brand-800">{title}</legend><div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{children}</div></fieldset>;
}
function ScoreLine({ score, st, meta, label }: { score: number | null; st: any; meta: Meta; label: string }) {
  const lvl = levelOf(score, st);
  return <div className="flex items-center gap-2 text-xs">{label} = probabilité × impact :{score == null ? <span className="text-ink-500">non évaluée</span> : <span className={cx('rounded px-2 py-0.5 font-semibold', LEVEL_BG[lvl!])}>{score} / 25 · {meta.levels[lvl!]}</span>}</div>;
}

// ------------------------------------------------------------ Fiche de risque
function RiskDetail({ ctx, id, onClose }: { ctx: Ctx; id: number; onClose: () => void }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm(); const M = ctx.meta;
  const d = useLoad(() => api.get(`/risks/item/${id}`), [id, ctx.version]);
  const [tab, setTab] = useState('fiche'); const [assess, setAssess] = useState(false); const [action, setAction] = useState<any>(null);
  const r = d.data;
  const done = () => { d.reload(); ctx.bump(); };
  return (
    <Modal open wide onClose={onClose} title={r ? `${r.code} — ${r.title}` : 'Risque'}
      footer={r && <>
        <span className="mr-auto flex gap-3">
          {can('risk.validate') && (r.archived_at
            ? <button className="text-sm text-brand-700 hover:underline" onClick={async () => { try { await api.post(`/risks/item/${id}/unarchive`, {}); toast('Risque désarchivé.'); done(); } catch (e) { toast(errorText(e), 'bad'); } }}>Désarchiver</button>
            : <button className="text-sm text-ink-600 hover:underline" onClick={async () => { const c = await confirm({ title: 'Archiver le risque', reason: 'required', confirmLabel: 'Archiver', message: 'Le risque sort du registre actif et des tableaux de bord ; il reste consultable avec le filtre « Archivés ».' }); if (!c.ok) return; try { await api.post(`/risks/item/${id}/archive`, { reason: c.reason }); toast('Risque archivé.'); done(); } catch (e) { toast(errorText(e), 'bad'); } }}>Archiver</button>)}
          <DeleteLink entity="risks" id={id} onDone={() => { ctx.bump(); onClose(); }} className="text-sm text-red-700 hover:underline" />
        </span>
        {can('risk.write') && !r.archived_at && <><Button onClick={() => setAssess(true)}>Réévaluer</Button><Button onClick={() => ctx.edit(r)}>Modifier</Button></>}
        <Button onClick={onClose}>Fermer</Button></>}>
      {d.loading || !r ? <Spinner /> : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">{M.statuses[r.status]}</Badge>{r.is_strategic && <Badge tone="info">Stratégique</Badge>}{r.archived_at && <Badge tone="neutral">Archivé le {dfr(r.archived_at)}</Badge>}
            {r.source !== 'manuel' && <Badge tone="info">{r.source === 'alerte' ? 'Issu d’une alerte automatique validée' : 'Issu d’un incident'}</Badge>}
            {r.categories.map((c: any) => <Badge key={c.id} tone={c.primary ? 'good' : 'neutral'}>{c.name}</Badge>)}
          </div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="Risque inhérent" value={<LevelBadge level={r.inherent_level} score={r.inherent_score} meta={M} />} hint={r.inherent_probability ? `P ${r.inherent_probability} × I ${r.inherent_impact}` : undefined} />
            <Stat label="Risque résiduel" value={r.residual_score == null ? '—' : <LevelBadge level={r.residual_level} score={r.residual_score} meta={M} />} hint={r.residual_probability ? `P ${r.residual_probability} × I ${r.residual_impact}` : 'Non évalué'} />
            <Stat label="Responsable" value={<span className="text-base">{r.owner ?? '—'}</span>} hint={r.department_name ?? 'Tout le club'} />
            <Stat label="Prochaine évaluation" value={<span className="text-base">{dfr(r.next_review_on)}</span>} hint={`Identifié le ${dfr(r.identified_on)}`} />
          </div>
          <Tabs tabs={[{ value: 'fiche', label: 'Fiche' }, { value: 'actions', label: `Plan de traitement (${r.actions.length})` }, { value: 'evaluations', label: `Évaluations (${r.assessments.length})` }, { value: 'liens', label: 'Incidents, KRI, alerte' }, { value: 'historique', label: 'Historique' }]} value={tab} onChange={setTab} />
          {tab === 'fiche' && <dl className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
            {[['Description', r.description], ['Origine', r.origin === 'externe' ? 'Externe' : 'Interne'], ['Sous-catégorie', r.subcategory], ['Causes potentielles', r.causes], ['Conséquences possibles', r.consequences], ['Objectif stratégique concerné', r.strategic_objective],
              ['Mesures de prévention existantes', r.existing_controls], ['Mesures correctives proposées', r.proposed_measures], ['Stratégie de traitement', M.strategies[r.treatment_strategy]]].map(([k, x]) => (
              <div key={k as string}><dt className="text-[11px] font-medium uppercase text-ink-500">{k}</dt><dd className="whitespace-pre-wrap">{x || <span className="text-ink-400">Non renseigné</span>}</dd></div>))}
          </dl>}
          {tab === 'actions' && <div>
            {can('risk.write') && !r.archived_at && <Button size="sm" variant="primary" className="mb-2" onClick={() => setAction({ treatment_strategy: r.treatment_strategy ?? 'reduction', priority: 'moyenne', status: 'planifiee', start_date: todayISO() })}>Ajouter une action</Button>}
            <ActionList rows={r.actions} meta={M} onEdit={can('risk.write') ? setAction : undefined} onReload={done} />
          </div>}
          {tab === 'evaluations' && <AssessmentHistory rows={r.assessments} meta={M} />}
          {tab === 'liens' && <div className="space-y-2">
            <div><div className="text-[11px] font-medium uppercase text-ink-500">Incidents reliés</div>{r.incidents.length ? r.incidents.map((i: any) => <div key={i.id}>{i.code} · {dfr(i.occurred_on)} · {i.title} ({M.severities[i.severity]}, {INC_STATUS[i.resolution_status]})</div>) : <span className="text-ink-400">Aucun</span>}</div>
            <div><div className="text-[11px] font-medium uppercase text-ink-500">Indicateurs clés de risque suivis</div>{r.kris.length ? r.kris.map((k: any) => <div key={k.id}>{k.code} · {k.name}</div>) : <span className="text-ink-400">Aucun (à relier depuis l’onglet KRI)</span>}</div>
            {r.source_alert && <div><div className="text-[11px] font-medium uppercase text-ink-500">Alerte d’origine ({r.source_alert.origin === 'kri' ? 'KRI' : 'règle du contrôle de gestion'}), détectée le {dfr(r.source_alert.detected_at)}</div>{r.source_alert.reason}</div>}
          </div>}
          {tab === 'historique' && <History rows={r.history} />}
        </div>)}
      {assess && r && <AssessModal risk={r} meta={M} onClose={() => setAssess(false)} onSaved={() => { setAssess(false); done(); toast('Évaluation enregistrée ; criticité recalculée.'); }} />}
      {action && r && <ActionModal riskId={r.id} initial={action} meta={M} onClose={() => setAction(null)} onSaved={() => { setAction(null); done(); }} />}
    </Modal>
  );
}
function AssessmentHistory({ rows, meta }: { rows: any[]; meta: Meta }) {
  const data = [...rows].reverse().map((a) => ({ date: dfr(a.assessed_on), inherent: sc(a.inherent_probability, a.inherent_impact), residual: sc(a.residual_probability, a.residual_impact) }));
  return (
    <div className="space-y-3">
      {rows.length > 1 && <ResponsiveContainer width="100%" height={160}><LineChart data={data}><CartesianGrid stroke="#ece9e4" vertical={false} /><XAxis dataKey="date" tick={{ fontSize: 10 }} /><YAxis domain={[0, 25]} width={28} tick={{ fontSize: 10 }} /><Tooltip /><Legend wrapperStyle={{ fontSize: 11 }} />
        <Line dataKey="inherent" name="Inhérent" stroke="#c9553f" isAnimationActive={false} /><Line dataKey="residual" name="Résiduel" stroke="#1a4f36" isAnimationActive={false} connectNulls /></LineChart></ResponsiveContainer>}
      <table className="min-w-full text-sm"><thead className="text-left text-[11px] uppercase text-ink-500"><tr><th className="py-1">Date</th><th>Inhérent</th><th>Résiduel</th><th>Commentaire</th><th>Par</th></tr></thead>
        <tbody className="divide-y divide-stone-100">{rows.map((a) => <tr key={a.id}><td className="py-1">{dfr(a.assessed_on)}</td>
          <td>{a.inherent_probability ? `${a.inherent_probability} × ${a.inherent_impact} = ${sc(a.inherent_probability, a.inherent_impact)}` : '—'}</td><td>{a.residual_probability ? `${a.residual_probability} × ${a.residual_impact} = ${sc(a.residual_probability, a.residual_impact)}` : '—'}</td>
          <td>{a.comment}</td><td className="text-xs text-ink-500">{a.assessed_by_name}</td></tr>)}</tbody></table>
      {!rows.length && <p className="text-ink-500">Aucune évaluation : le risque n’est pas encore évalué.</p>}
      <p className="text-[11px] text-ink-500">Échelles : probabilité {[1, 2, 3, 4, 5].map((i) => `${i} ${meta.probability[i]}`).join(', ')} ; impact {[1, 2, 3, 4, 5].map((i) => `${i} ${meta.impact[i]}`).join(', ')}.</p>
    </div>
  );
}
const FIELD_LABELS: Record<string, string> = {
  title: 'Intitulé', description: 'Description', subcategory: 'Sous-catégorie', origin: 'Origine', causes: 'Causes', consequences: 'Conséquences', strategic_objective: 'Objectif stratégique', is_strategic: 'Stratégique',
  identified_on: 'Date d’identification', owner_user_id: 'Responsable (utilisateur)', owner_name: 'Responsable', department_id: 'Département', inherent_probability: 'Probabilité inhérente', inherent_impact: 'Impact inhérent',
  existing_controls: 'Mesures existantes', proposed_measures: 'Mesures proposées', residual_probability: 'Probabilité résiduelle', residual_impact: 'Impact résiduel', treatment_strategy: 'Stratégie', next_review_on: 'Prochaine évaluation',
  status: 'Statut', categories: 'Catégories', archived_at: 'Archivage', due_date: 'Date limite', responsible: 'Responsable', priority: 'Priorité', actual_result: 'Résultat obtenu', expected_result: 'Résultat attendu', budget_cents: 'Budget (centimes)',
  start_date: 'Date de début', objective: 'Objectif', comment: 'Commentaire', completed_at: 'Réalisée le', severity: 'Gravité', resolution_status: 'État de résolution', resolved_on: 'Résolu le', lessons_learned: 'Retour d’expérience',
  threshold_alert: 'Seuil d’alerte', threshold_critical: 'Seuil critique', threshold_normal: 'Seuil normal', value: 'Valeur', risk_decision: 'Décision', crisis_status: 'Crise', low_max: 'Seuil faible', moderate_max: 'Seuil modéré',
};
const SKIP = new Set(['updated_at', 'created_at', 'id', 'club_id', 'updated_by', 'recorded_at', 'created_by']);
const show = (x: any) => (x == null || x === '' ? '∅' : typeof x === 'object' ? JSON.stringify(x) : String(x).length > 120 ? String(x).slice(0, 120) + '…' : String(x));
function History({ rows }: { rows: any[] }) {
  if (!rows.length) return <p className="text-ink-500">Aucune modification enregistrée.</p>;
  const A: Record<string, string> = { create: 'Création', update: 'Modification', delete: 'Suppression', restore: 'Restauration', archive: 'Archivage', unarchive: 'Désarchivage', export: 'Export', refresh: 'Actualisation', migration: 'Migration' };
  return (
    <ul className="space-y-2">{rows.map((h) => {
      const keys = Array.from(new Set([...Object.keys(h.before ?? {}), ...Object.keys(h.after ?? {})])).filter((k) => !SKIP.has(k) && JSON.stringify(h.before?.[k] ?? null) !== JSON.stringify(h.after?.[k] ?? null));
      return (
        <li key={h.id ?? h.at} className="rounded border border-stone-200 p-2">
          <div className="text-xs text-ink-500">{dtfr(h.at)} · <b className="text-ink-700">{h.user_label ?? 'Système'}</b> · {A[h.action] ?? h.action}{h.entity && h.entity !== 'risks' ? ` (${h.entity === 'actions' ? 'action' : h.entity === 'risk_incidents' ? 'incident' : h.entity})` : ''}{h.reason ? ` — ${h.reason}` : ''}</div>
          {h.action === 'update' && keys.length > 0 && <table className="mt-1 text-xs"><tbody>{keys.slice(0, 15).map((k) => <tr key={k}><td className="pr-2 text-ink-500">{FIELD_LABELS[k] ?? k}</td><td className="pr-2 text-red-800 line-through decoration-red-300">{show(h.before?.[k])}</td><td className="text-emerald-800">{show(h.after?.[k])}</td></tr>)}</tbody></table>}
        </li>
      );
    })}</ul>
  );
}
function AssessModal({ risk, meta, onClose, onSaved }: { risk: any; meta: Meta; onClose: () => void; onSaved: () => void }) {
  const { can } = useApp();
  const [v, setV] = useState<any>({ assessed_on: todayISO(), inherent_probability: risk.inherent_probability ?? '', inherent_impact: risk.inherent_impact ?? '', residual_probability: risk.residual_probability ?? '', residual_impact: risk.residual_impact ?? '', comment: '', next_review_on: '', status: '' });
  const [err, setErr] = useState<string | null>(null);
  const n = (x: any) => (x === '' ? null : Number(x));
  const inh = sc(v.inherent_probability, v.inherent_impact), res = sc(v.residual_probability, v.residual_impact);
  const PI = (k: 'probability' | 'impact', name: string) => <Select value={v[name]} onChange={(x) => setV({ ...v, [name]: x })} placeholder="—" options={[1, 2, 3, 4, 5].map((i) => ({ value: i, label: `${i} · ${meta[k][i]}` }))} />;
  return (
    <Modal open onClose={onClose} title={`Évaluer ${risk.code}`} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!inh || v.comment.trim().length < 3} onClick={async () => {
      setErr(null);
      try { await api.post(`/risks/item/${risk.id}/assess`, { assessed_on: v.assessed_on, inherent_probability: n(v.inherent_probability), inherent_impact: n(v.inherent_impact), residual_probability: n(v.residual_probability), residual_impact: n(v.residual_impact), comment: v.comment.trim(), next_review_on: v.next_review_on || null, ...(v.status ? { status: v.status } : {}) }); onSaved(); }
      catch (e) { setErr(errorText(e)); }
    }}>Enregistrer l’évaluation</Button></>}>
      <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-900 sm:col-span-2">{err}</div>}
        <Field label="Date de l’évaluation"><input type="date" className={inputCls} value={v.assessed_on} onChange={(e) => setV({ ...v, assessed_on: e.target.value })} /></Field><div />
        <Field label="Probabilité inhérente">{PI('probability', 'inherent_probability')}</Field><Field label="Impact inhérent">{PI('impact', 'inherent_impact')}</Field>
        <div className="sm:col-span-2"><ScoreLine score={inh} st={meta.settings} meta={meta} label="Inhérent" /></div>
        <Field label="Probabilité résiduelle">{PI('probability', 'residual_probability')}</Field><Field label="Impact résiduel">{PI('impact', 'residual_impact')}</Field>
        <div className="sm:col-span-2"><ScoreLine score={res} st={meta.settings} meta={meta} label="Résiduel" /></div>
        <Field label="Commentaire d’évaluation *" className="sm:col-span-2"><textarea rows={2} className={inputCls} value={v.comment} onChange={(e) => setV({ ...v, comment: e.target.value })} placeholder="Éléments qui justifient l’évaluation" /></Field>
        <Field label="Prochaine évaluation" help={`Par défaut : ${meta.settings.review_months} mois`}><input type="date" className={inputCls} value={v.next_review_on} onChange={(e) => setV({ ...v, next_review_on: e.target.value })} /></Field>
        <Field label="Nouveau statut"><Select value={v.status} onChange={(x) => setV({ ...v, status: x })} placeholder="Inchangé" options={Object.entries(meta.statuses).filter(([k]) => k !== 'cloture' || can('risk.validate')).map(([value, label]) => ({ value, label: label as string }))} /></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ Plans de traitement
const actionFields = (meta: Meta): FieldSpec[] => [
  { name: 'title', label: 'Description de l’action', required: true },
  { name: 'objective', label: 'Objectif', type: 'textarea' },
  { name: 'treatment_strategy', label: 'Stratégie', type: 'select', required: true, half: true, options: Object.entries(meta.strategies).map(([value, label]) => ({ value, label: label as string })) },
  { name: 'priority', label: 'Priorité', type: 'select', required: true, half: true, options: Object.entries(PRIO).map(([value, label]) => ({ value, label })) },
  { name: 'responsible', label: 'Responsable', required: true, half: true },
  { name: 'responsible_user_id', label: 'Compte du responsable (facultatif)', type: 'select', half: true, options: meta.users.map((u: any) => ({ value: u.id, label: u.full_name })) },
  { name: 'budget_cents', label: 'Budget prévisionnel (MAD)', type: 'money', half: true },
  { name: 'status', label: 'Statut', type: 'select', required: true, half: true, options: Object.entries(ACT_STATUS).map(([value, label]) => ({ value, label })) },
  { name: 'start_date', label: 'Date de début', type: 'date', half: true },
  { name: 'due_date', label: 'Date limite', type: 'date', required: true, half: true },
  { name: 'expected_result', label: 'Résultat attendu', type: 'textarea' },
  { name: 'actual_result', label: 'Résultat obtenu', type: 'textarea', help: 'Obligatoire pour une action réalisée.' },
  { name: 'completed_at', label: 'Réalisée le', type: 'date', half: true, showIf: (v) => v.status === 'realisee' },
  { name: 'comment', label: 'Commentaire', type: 'textarea' },
];
function ActionModal({ riskId, initial, meta, onClose, onSaved }: { riskId: number; initial: any; meta: Meta; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const fix = (x: any) => ({ ...x, start_date: x.start_date ? String(x.start_date).slice(0, 10) : '', due_date: x.due_date ? String(x.due_date).slice(0, 10) : '', completed_at: x.completed_at ? String(x.completed_at).slice(0, 10) : '' });
  return <FormModal open wide onClose={onClose} title={initial.id ? 'Modifier l’action de traitement' : 'Nouvelle action de traitement'} fields={actionFields(meta)} initial={fix(initial)}
    onSubmit={async (p) => { if (initial.id) await api.put(`/risks/actions/${initial.id}`, p); else await api.post(`/risks/item/${riskId}/actions`, p); toast('Action enregistrée (visible aussi dans Gouvernance et actions).'); onSaved(); }} />;
}
function ActionList({ rows, meta, onEdit, onReload, withRisk, onOpenRisk }: { rows: any[]; meta: Meta; onEdit?: (a: any) => void; onReload: () => void; withRisk?: boolean; onOpenRisk?: (id: number) => void }) {
  const today = todayISO();
  if (!rows.length) return <p className="text-ink-500">Aucune action de traitement.</p>;
  return (
    <div className="overflow-x-auto"><table className="min-w-full text-sm">
      <thead className="bg-stone-50 text-left text-[11px] uppercase text-ink-500"><tr>{withRisk && <th className="px-2 py-1.5">Risque</th>}<th className="px-2 py-1.5">Action</th><th className="px-2">Stratégie</th><th className="px-2">Responsable</th><th className="px-2">Priorité</th><th className="px-2">Échéance</th><th className="px-2">Statut</th><th className="px-2 text-right">Budget</th><th /></tr></thead>
      <tbody className="divide-y divide-stone-100">{rows.map((a) => {
        const late = ['planifiee', 'en_cours'].includes(a.status) && String(a.due_date).slice(0, 10) < today;
        return (
          <tr key={a.id} className={late ? 'bg-red-50/50' : ''}>
            {withRisk && <td className="px-2 py-1.5"><button className="text-brand-800 hover:underline" onClick={() => onOpenRisk?.(a.risk_id)}>{a.risk_code}</button></td>}
            <td className="px-2 py-1.5"><div className="font-medium">{a.title}</div>{a.objective && <div className="text-xs text-ink-500">{a.objective}</div>}{a.actual_result && <div className="text-xs text-emerald-800">Résultat : {a.actual_result}</div>}</td>
            <td className="px-2">{meta.strategies[a.treatment_strategy] ?? '—'}</td><td className="px-2">{a.responsible}</td><td className="px-2">{PRIO[a.priority] ?? '—'}</td>
            <td className={cx('px-2 whitespace-nowrap', late && 'font-medium text-red-700')}>{dfr(String(a.due_date).slice(0, 10))}{late && ' · en retard'}</td>
            <td className="px-2">{ACT_STATUS[a.status]}{a.status === 'realisee' && a.completed_at ? ` le ${dfr(String(a.completed_at).slice(0, 10))}` : ''}</td>
            <td className="px-2 text-right tabular-nums">{a.budget_cents == null ? '—' : mad(a.budget_cents)}</td>
            <td className="whitespace-nowrap px-2 text-right text-xs">{onEdit && <button className="text-brand-700 hover:underline" onClick={() => onEdit(a)}>Modifier</button>} <DeleteLink entity="actions" id={a.id} onDone={onReload} /></td>
          </tr>
        );
      })}</tbody>
    </table></div>
  );
}
function TreatmentTab({ ctx }: { ctx: Ctx }) {
  const { can } = useApp(); const [sp, setSp] = useSearchParams();
  const [status, setStatus] = useState(sp.get('late') ? '' : 'ouvertes'); const [strategy, setStrategy] = useState(''); const [late, setLate] = useState(!!sp.get('late'));
  const list = useLoad(() => api.get<any[]>('/risks/actions' + qs({ status, strategy, late: late ? '1' : '' })), [status, strategy, late, ctx.version]);
  const [edit, setEdit] = useState<any>(null);
  const rows = list.data ?? [];
  const by = (k: string) => rows.filter((a) => a.treatment_strategy === k).length;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-6">
        {Object.entries(ctx.meta.strategies).map(([k, l]) => <Stat key={k} label={l as string} value={by(k)} />)}
        <Stat label="En retard" value={<span className="text-red-700">{rows.filter((a) => a.late).length}</span>} />
        <Stat label="Budget prévu" value={<span className="text-base">{mad(rows.reduce((s, a) => s + Number(a.budget_cents ?? 0), 0))}</span>} />
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Statut"><Select className="w-40" value={status} onChange={setStatus} placeholder="Tous" options={[{ value: 'ouvertes', label: 'Ouvertes' }, ...Object.entries(ACT_STATUS).map(([value, label]) => ({ value, label }))]} /></Field>
        <Field label="Stratégie"><Select className="w-40" value={strategy} onChange={setStrategy} placeholder="Toutes" options={Object.entries(ctx.meta.strategies).map(([value, label]) => ({ value, label: label as string }))} /></Field>
        <label className="flex items-center gap-1.5 pb-2 text-xs"><input type="checkbox" checked={late} onChange={(e) => { setLate(e.target.checked); setSp(new URLSearchParams(), { replace: true }); }} />En retard uniquement</label>
        <span className="pb-2 text-[11px] text-ink-500">Pour ajouter une action, ouvrez le risque concerné (onglet « Plan de traitement »).</span>
      </div>
      <Card pad={false}>{list.loading ? <Spinner /> : <ActionList rows={rows} meta={ctx.meta} withRisk onOpenRisk={ctx.open} onEdit={can('risk.write') ? setEdit : undefined} onReload={list.reload} />}</Card>
      {edit && <ActionModal riskId={edit.risk_id} initial={edit} meta={ctx.meta} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload(); ctx.bump(); }} />}
    </div>
  );
}

// ------------------------------------------------------------ Évaluation : alertes à examiner, risques à évaluer, réévaluations dues
function EvaluationTab({ ctx }: { ctx: Ctx }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm(); const M = ctx.meta;
  const risks = useLoad(() => api.get<any[]>('/risks'), [ctx.version]);
  const signals = useLoad(() => (M.restricted ? Promise.resolve([]) : api.get<any[]>('/risks/signals')), [ctx.version]);
  const [assess, setAssess] = useState<any>(null); const [link, setLink] = useState<any>(null);
  const today = todayISO();
  const pending = (risks.data ?? []).filter((r) => r.inherent_score == null && r.status !== 'cloture');
  const due = (risks.data ?? []).filter((r) => r.inherent_score != null && !r.closed && r.next_review_on && r.next_review_on <= today);
  const convert = async (a: any) => {
    try { const prop = await api.get(`/risks/signals/${a.id}/proposal`); ctx.edit(prop, { url: `/risks/signals/${a.id}/convert`, title: 'Valider l’alerte en risque', note: `${prop.note} Alerte : « ${a.reason} »` }); }
    catch (e) { toast(errorText(e), 'bad'); }
  };
  const reject = async (a: any) => {
    const c = await confirm({ title: 'Rejeter l’alerte', reason: 'required', confirmLabel: 'Rejeter', message: <div><p className="mb-1">{a.reason}</p><p className="text-xs text-ink-500">L’alerte est classée sans suite ; le motif est conservé dans son historique et dans le journal.</p></div> });
    if (!c.ok) return; try { await api.post(`/risks/signals/${a.id}/reject`, { reason: c.reason }); toast('Alerte rejetée.'); ctx.bump(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  return (
    <div className="space-y-4">
      {!M.restricted && <Card title={`Alertes à examiner avant enregistrement (${(signals.data ?? []).length})`} pad={false}>
        <p className="px-4 pt-2 text-xs text-ink-500">Alertes générées automatiquement par les règles du contrôle de gestion (budget, créances, dettes, contrats, rapports, actions) et par les KRI. Aucune n’est enregistrée comme risque sans votre validation : vous pouvez la valider (fiche préremplie, à compléter), la rattacher à un risque existant ou la rejeter.</p>
        {signals.loading ? <Spinner /> : (signals.data ?? []).length ? <ul className="divide-y divide-stone-100">{signals.data!.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2 px-4 py-2">
            <Badge tone={a.priority === 'haute' ? 'bad' : a.priority === 'moyenne' ? 'warn' : 'neutral'}>{a.priority}</Badge>
            <Badge tone="info">{a.origin === 'kri' ? `Automatique · KRI ${a.kri_code}` : `Automatique · ${a.rule_label ?? 'règle'}`}</Badge>
            <span className="min-w-0 flex-1 text-sm">{a.reason}<span className="block text-[11px] text-ink-500">Détectée le {dtfr(a.detected_at)}</span></span>
            {can('risk.validate') ? <span className="flex gap-2 text-xs">
              <Button size="sm" variant="primary" onClick={() => convert(a)}>Valider en risque</Button>
              <Button size="sm" onClick={() => setLink(a)}>Rattacher</Button>
              <Button size="sm" onClick={() => reject(a)}>Rejeter</Button></span> : <span className="text-[11px] text-ink-500">Décision réservée aux personnes habilitées à valider</span>}
          </li>))}</ul> : <p className="px-4 py-3 text-sm text-ink-500">Aucune alerte en attente.</p>}
      </Card>}
      <Card title={`Risques identifiés à évaluer (${pending.length})`} pad={false}>
        {pending.length ? <ul className="divide-y divide-stone-100">{pending.map((r) => <li key={r.id} className="flex items-center gap-3 px-4 py-2">
          <button className="min-w-0 flex-1 text-left" onClick={() => ctx.open(r.id)}><span className="block text-sm font-medium">{r.code} — {r.title}</span><span className="text-xs text-ink-500">Identifié le {dfr(r.identified_on)} · {r.owner ?? '—'}</span></button>
          {can('risk.write') && <Button size="sm" variant="primary" onClick={() => setAssess(r)}>Évaluer</Button>}</li>)}</ul> : <p className="px-4 py-3 text-sm text-ink-500">Tous les risques sont évalués.</p>}
      </Card>
      <Card title={`Réévaluations dues (${due.length})`} pad={false}>
        {due.length ? <ul className="divide-y divide-stone-100">{due.map((r) => <li key={r.id} className="flex items-center gap-3 px-4 py-2">
          <button className="min-w-0 flex-1 text-left" onClick={() => ctx.open(r.id)}><span className="block text-sm font-medium">{r.code} — {r.title}</span><span className="text-xs text-amber-700">Prévue le {dfr(r.next_review_on)}</span></button>
          <LevelBadge level={r.current_level} score={r.current_score} meta={M} />{can('risk.write') && <Button size="sm" onClick={() => setAssess(r)}>Réévaluer</Button>}</li>)}</ul> : <p className="px-4 py-3 text-sm text-ink-500">Aucune réévaluation en retard.</p>}
      </Card>
      <Card title="Grille d’évaluation">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3 text-sm">
          <div><div className="mb-1 font-medium">Probabilité d’occurrence</div><ol className="space-y-0.5">{[1, 2, 3, 4, 5].map((i) => <li key={i}><b>{i}</b> — {M.probability[i]}</li>)}</ol></div>
          <div><div className="mb-1 font-medium">Impact</div><ol className="space-y-0.5">{[1, 2, 3, 4, 5].map((i) => <li key={i}><b>{i}</b> — {M.impact[i]}</li>)}</ol></div>
          <div><div className="mb-1 font-medium">Criticité = probabilité × impact</div><p>Faible : 1 à {M.settings.low_max}<br />Modéré : {M.settings.low_max + 1} à {M.settings.moderate_max}<br />Élevé : {M.settings.moderate_max + 1} à 25</p>
            <p className="mt-1 text-xs text-ink-500">Seuils modifiables par l’administrateur (onglet Rapports et historiques &gt; Paramètres).</p></div>
        </div>
      </Card>
      {assess && <AssessModal risk={assess} meta={M} onClose={() => setAssess(null)} onSaved={() => { setAssess(null); ctx.bump(); toast('Évaluation enregistrée.'); }} />}
      {link && <LinkModal alert={link} risks={(risks.data ?? []).filter((r) => !r.archived_at)} onClose={() => setLink(null)} onDone={() => { setLink(null); ctx.bump(); }} />}
    </div>
  );
}
function LinkModal({ alert, risks, onClose, onDone }: { alert: any; risks: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const [rid, setRid] = useState(''); const [reason, setReason] = useState('');
  return (
    <Modal open onClose={onClose} title="Rattacher l’alerte à un risque existant" footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!rid} onClick={async () => { try { await api.post(`/risks/signals/${alert.id}/link`, { risk_id: Number(rid), reason: reason || null }); toast('Alerte rattachée.'); onDone(); } catch (e) { toast(errorText(e), 'bad'); } }}>Rattacher</Button></>}>
      <div className="space-y-3 text-sm"><p className="rounded bg-stone-50 p-2">{alert.reason}</p>
        <Field label="Risque"><Select value={rid} onChange={setRid} placeholder="— Choisir —" options={risks.map((r) => ({ value: r.id, label: `${r.code} — ${r.title}` }))} /></Field>
        <Field label="Commentaire"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field></div>
    </Modal>
  );
}

// ------------------------------------------------------------ KRI
function KriTab({ ctx }: { ctx: Ctx }) {
  const { can } = useApp(); const toast = useToast(); const M = ctx.meta;
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const list = useLoad(() => (M.restricted ? Promise.resolve([]) : api.get<any[]>('/risks/kri' + qs({ period: `${month}-01` }))), [month, ctx.version]);
  const risks = useLoad(() => api.get<any[]>('/risks'), []);
  const [open, setOpen] = useState<any>(null); const [measure, setMeasure] = useState<any>(null); const [config, setConfig] = useState<any>(null); const [busy, setBusy] = useState(false);
  if (M.restricted) return <Empty>Les KRI portent sur l’ensemble du club : ils ne sont pas accessibles avec un accès limité à des départements.</Empty>;
  const rows = list.data ?? [];
  const families = ['financier', 'sportif', 'organisationnel', 'commercial'];
  const count = (s: string) => rows.filter((k) => k.status === s && k.active).length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Mois mesuré"><input type="month" className={cx(inputCls, 'w-40')} value={month} max={todayISO().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>
        {can('risk.write') && <Button disabled={busy} onClick={async () => { setBusy(true); try { const r = await api.post('/risks/kri/refresh', { period: `${month}-01` }); toast(`${r.saved} valeur(s) automatique(s) enregistrée(s) ; ${r.alerts} nouvelle(s) alerte(s).`); ctx.bump(); } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); } }}>Enregistrer les mesures automatiques du mois</Button>}
        {can('settings.manage') && <Button onClick={() => setConfig({ family: 'organisationnel', unit: 'nombre', frequency: 'mensuel', direction: 'hausse_defavorable', active: true })}>Nouveau KRI</Button>}
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
        <Stat label="Normal" value={<span className="text-emerald-700">{count('normal')}</span>} /><Stat label="Alerte" value={<span className="text-amber-700">{count('alerte')}</span>} />
        <Stat label="Critique" value={<span className="text-red-700">{count('critique')}</span>} /><Stat label="Seuils à définir" value={count('seuils_non_definis')} /><Stat label="Données manquantes" value={count('donnees_manquantes')} />
      </div>
      {list.loading ? <Spinner /> : families.map((fam) => {
        const items = rows.filter((k) => k.family === fam); if (!items.length) return null;
        return (
          <Card key={fam} title={FAMILY_KRI[fam]} pad={false}>
            <div className="overflow-x-auto"><table className="min-w-full text-sm">
              <thead className="bg-stone-50 text-left text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5">KRI</th><th className="px-2">Indicateur</th><th className="px-2 text-right">Valeur</th><th className="px-2">Statut</th><th className="px-2 text-right">Seuils (normal / alerte / critique)</th><th className="px-2">Évolution</th><th className="px-2">Source</th><th className="px-2">Responsable</th><th /></tr></thead>
              <tbody className="divide-y divide-stone-100">{items.map((k) => (
                <tr key={k.id} className={cx('cursor-pointer hover:bg-stone-50', !k.active && 'opacity-50')} onClick={() => setOpen(k)}>
                  <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs">{k.code}</td>
                  <td className="px-2"><div className="font-medium">{k.name}</div><div className="text-[11px] text-ink-500">{k.frequency}{k.risk_code ? ` · risque ${k.risk_code}` : ''}</div></td>
                  <td className="px-2 text-right tabular-nums">{k.value == null ? <span className="text-xs font-medium text-amber-700" title={k.reason}>Données manquantes</span> : kriFmt(k, k.value)}</td>
                  <td className="px-2"><Badge tone={KRI_TONE[k.status]}>{M.kri_status[k.status]}</Badge></td>
                  <td className="whitespace-nowrap px-2 text-right text-xs tabular-nums">{[k.threshold_normal, k.threshold_alert, k.threshold_critical].map((t) => (t == null ? '—' : kriFmt(k, Number(t)))).join(' / ')}</td>
                  <td className="px-2"><Spark data={k.history} /></td>
                  <td className="px-2 text-[11px] text-ink-500">{k.auto_key ? 'Calcul automatique' : 'Saisie'}</td>
                  <td className="px-2 text-xs">{k.responsible_name ?? '—'}</td>
                  <td className="whitespace-nowrap px-2 text-right text-xs" onClick={(e) => e.stopPropagation()}>
                    {!k.auto_key && can('risk.write') && <button className="text-brand-700 hover:underline" onClick={() => setMeasure(k)}>Saisir</button>}
                    {can('settings.manage') && <button className="ml-2 text-brand-700 hover:underline" onClick={() => setConfig(k)}>Paramétrer</button>}
                  </td>
                </tr>))}</tbody>
            </table></div>
          </Card>
        );
      })}
      <p className="text-[11px] text-ink-500">Les KRI calculés automatiquement reprennent les données déjà saisies dans l’application (recettes, dépenses, budget, trésorerie, contrats, indisponibilités, feuilles de match, plan d’action, incidents) : aucune double saisie. Les seuils sont fixés par le club ; un KRI sans seuil n’émet pas d’alerte.</p>
      {open && <KriDetail k={open} meta={M} onClose={() => setOpen(null)} />}
      {measure && <FormModal open onClose={() => setMeasure(null)} title={`Mesure ${measure.code} — ${measure.name}`} initial={{ period: `${month}-01`, value: measure.recorded ? measure.value : '', note: '' }}
        fields={[{ name: 'period', label: 'Mois (premier jour)', type: 'date', required: true, half: true }, { name: 'value', label: `Valeur (${measure.unit})`, type: 'number', required: true, half: true, step: 'any' }, { name: 'note', label: 'Commentaire / justification', type: 'textarea' }]}
        onSubmit={async (p) => { const r = await api.post(`/risks/kri/${measure.id}/values`, p); toast(r.alerts ? 'Mesure enregistrée : seuil dépassé, alerte créée.' : 'Mesure enregistrée.'); ctx.bump(); }} />}
      {config && <KriConfig k={config} meta={M} risks={risks.data ?? []} onClose={() => setConfig(null)} onSaved={() => { setConfig(null); ctx.bump(); }} />}
    </div>
  );
}
function Spark({ data }: { data: any[] }) {
  if (!data?.length) return <span className="text-[11px] text-ink-400">—</span>;
  if (data.length === 1) return <span className="text-[11px] text-ink-500">1 mesure</span>;
  return <div className="h-7 w-24"><ResponsiveContainer><LineChart data={data}><Line dataKey="value" stroke="#1a4f36" dot={false} strokeWidth={1.5} isAnimationActive={false} /></LineChart></ResponsiveContainer></div>;
}
function KriDetail({ k, meta, onClose }: { k: any; meta: Meta; onClose: () => void }) {
  const hist = k.history.map((h: any) => ({ ...h, label: monthShort(h.period) }));
  return (
    <Modal open wide onClose={onClose} title={`${k.code} — ${k.name}`} footer={<Button onClick={onClose}>Fermer</Button>}>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-2"><Badge tone={KRI_TONE[k.status]}>{meta.kri_status[k.status]}</Badge><Badge tone="neutral">{k.auto_key ? 'Calcul automatique' : 'Saisie manuelle'}</Badge><Badge tone="neutral">{k.frequency}</Badge></div>
        <dl className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {[['Définition', k.definition], ['Formule de calcul', k.formula], ['Source des données', k.data_source], ['Sens', k.direction === 'hausse_defavorable' ? 'Une hausse est défavorable' : 'Une baisse est défavorable'],
            ['Seuil normal', k.threshold_normal == null ? 'Non défini' : kriFmt(k, Number(k.threshold_normal))], ['Seuil d’alerte', k.threshold_alert == null ? 'Non défini' : kriFmt(k, Number(k.threshold_alert))],
            ['Seuil critique', k.threshold_critical == null ? 'Non défini' : kriFmt(k, Number(k.threshold_critical))], ['Responsable du suivi', k.responsible_name ?? 'Non désigné'],
            [`Valeur ${monthLabel(k.period)}`, k.value == null ? `Données manquantes${k.reason ? ` — ${k.reason}` : ''}` : kriFmt(k, k.value)], ['Risque associé', k.risk_code ? `${k.risk_code} — ${k.risk_title}` : 'Aucun']].map(([l, x]) => (
            <div key={l}><dt className="text-[11px] font-medium uppercase text-ink-500">{l}</dt><dd>{x}</dd></div>))}
        </dl>
        {k.details && <div className="rounded bg-stone-50 p-2 text-xs"><div className="mb-1 font-medium">Détail du calcul</div>{Object.entries(k.details).map(([a, b]) => <div key={a}><span className="text-ink-500">{a.replace(/_/g, ' ')} : </span>{Array.isArray(b) ? (b.length ? b.map((x: any) => (typeof x === 'object' ? Object.values(x).join(' ') : x)).join(' ; ') : 'aucun') : /cents$/.test(a) ? mad(Number(b)) : String(b)}</div>)}</div>}
        <div className="font-medium">Historique des mesures enregistrées</div>
        {hist.length ? <><ResponsiveContainer width="100%" height={180}><LineChart data={hist}><CartesianGrid stroke="#ece9e4" vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 10 }} /><YAxis width={40} tick={{ fontSize: 10 }} /><Tooltip formatter={(v: any) => kriFmt(k, v)} />
          <Line dataKey="value" name={k.name} stroke="#1a4f36" isAnimationActive={false} /></LineChart></ResponsiveContainer>
          <table className="min-w-full text-xs"><tbody className="divide-y divide-stone-100">{[...k.history].reverse().map((h: any) => <tr key={h.period}><td className="py-1">{monthLabel(h.period)}</td><td className="tabular-nums">{kriFmt(k, h.value)}</td><td>{h.origin === 'auto' ? 'Automatique' : 'Saisie'}</td><td>{h.recorded_by ?? ''}</td><td className="text-ink-500">{h.note ?? ''}</td></tr>)}</tbody></table></>
          : <p className="text-ink-500">Aucune mesure enregistrée. {k.auto_key ? 'Utilisez « Enregistrer les mesures automatiques du mois » pour conserver la valeur calculée.' : ''}</p>}
      </div>
    </Modal>
  );
}
function KriConfig({ k, meta, risks, onClose, onSaved }: { k: any; meta: Meta; risks: any[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast(); const auto = !!k.auto_key;
  const fields: FieldSpec[] = [
    { name: 'name', label: 'Nom de l’indicateur', required: true, disabled: auto },
    { name: 'family', label: 'Famille', type: 'select', required: true, half: true, disabled: auto, options: Object.entries(FAMILY_KRI).map(([value, label]) => ({ value, label })) },
    { name: 'unit', label: 'Unité', type: 'select', required: true, half: true, disabled: auto, options: ['%', 'MAD', 'nombre', 'jours'].map((u) => ({ value: u, label: u })) },
    { name: 'definition', label: 'Définition', type: 'textarea', required: true, disabled: auto }, { name: 'formula', label: 'Formule de calcul', type: 'textarea', required: true, disabled: auto },
    { name: 'data_source', label: 'Source des données', required: true, disabled: auto },
    { name: 'frequency', label: 'Fréquence de mesure', type: 'select', required: true, half: true, options: ['mensuel', 'trimestriel', 'annuel'].map((u) => ({ value: u, label: u })) },
    { name: 'direction', label: 'Sens défavorable', type: 'select', required: true, half: true, disabled: auto, options: [{ value: 'hausse_defavorable', label: 'Une hausse est défavorable' }, { value: 'baisse_defavorable', label: 'Une baisse est défavorable' }] },
    { name: 'threshold_normal', label: 'Seuil normal', type: 'number', half: true, step: 'any' }, { name: 'threshold_alert', label: 'Seuil d’alerte', type: 'number', half: true, step: 'any' },
    { name: 'threshold_critical', label: 'Seuil critique', type: 'number', half: true, step: 'any', help: 'Dépasser un seuil crée une alerte identifiée « KRI », à valider avant de devenir un risque.' },
    { name: 'responsible_user_id', label: 'Responsable du suivi', type: 'select', half: true, options: meta.users.map((u: any) => ({ value: u.id, label: u.full_name })) },
    { name: 'risk_id', label: 'Risque associé', type: 'select', options: risks.map((r: any) => ({ value: r.id, label: `${r.code} — ${r.title}` })) },
    { name: 'active', label: 'Indicateur suivi', type: 'checkbox' },
  ];
  const init = { ...k, threshold_normal: k.threshold_normal == null ? '' : Number(k.threshold_normal), threshold_alert: k.threshold_alert == null ? '' : Number(k.threshold_alert), threshold_critical: k.threshold_critical == null ? '' : Number(k.threshold_critical) };
  return <FormModal open wide onClose={onClose} title={k.id ? `Paramétrer ${k.code}` : 'Nouveau KRI (saisie manuelle)'} fields={fields} initial={init}
    onSubmit={async (p) => { if (k.id) await api.put(`/risks/kri/${k.id}`, p); else await api.post('/risks/kri', p); toast('KRI enregistré.'); onSaved(); }} />;
}

// ------------------------------------------------------------ Incidents et crises
const SEV_TONE: Record<string, any> = { mineure: 'neutral', moderee: 'warn', grave: 'bad', critique: 'bad' };
function IncidentsTab({ ctx }: { ctx: Ctx }) {
  const { can } = useApp(); const M = ctx.meta; const [sp] = useSearchParams();
  const [crisis, setCrisis] = useState(false);
  const list = useLoad(() => api.get<any[]>('/risks/incidents' + qs({ crisis: crisis ? '1' : '' })), [crisis, ctx.version]);
  const [open, setOpen] = useState<number | null>(sp.get('id') ? Number(sp.get('id')) : null); const [edit, setEdit] = useState<any>(null);
  return (
    <>
      {list.loading ? <Spinner /> : <DataTable rows={list.data ?? []} onRowClick={(r) => setOpen(r.id)} empty="Aucun incident enregistré." deletable={{ entity: 'risk_incidents', onDone: list.reload }}
        toolbar={<><label className="mr-auto flex items-center gap-1.5 text-xs"><input type="checkbox" checked={crisis} onChange={(e) => setCrisis(e.target.checked)} />Crises uniquement</label>
          {can('risk.write') && <Button variant="primary" onClick={() => setEdit({ occurred_on: todayISO(), severity: 'moderee', resolution_status: 'ouvert' })}>Déclarer un incident</Button>}</>}
        columns={[{ key: 'code', label: 'N°' }, { key: 'occurred_on', label: 'Date', render: (r) => dfr(String(r.occurred_on).slice(0, 10)) },
          { key: 'title', label: 'Incident', render: (r) => <span className="font-medium">{r.title}{r.is_crisis && <Badge tone={r.crisis_status === 'retour_normale' ? 'good' : 'bad'}>{r.crisis_status === 'retour_normale' ? 'Crise close' : 'Crise'}</Badge>}</span> },
          { key: 'category_name', label: 'Domaine', hideOnMobile: true }, { key: 'severity', label: 'Gravité', render: (r) => <Badge tone={SEV_TONE[r.severity]}>{M.severities[r.severity]}</Badge> },
          { key: 'responsible', label: 'Responsable', hideOnMobile: true }, { key: 'resolution_status', label: 'État', render: (r) => INC_STATUS[r.resolution_status] },
          { key: 'risk_code', label: 'Risque', render: (r) => r.risk_code ?? '—' }, { key: 'files', label: 'Pièces', align: 'center', hideOnMobile: true }]} />}
      {open && <IncidentDetail ctx={ctx} id={open} onClose={() => setOpen(null)} onEdit={(i) => setEdit(i)} onReload={list.reload} />}
      {edit && <IncidentForm meta={M} initial={edit} onClose={() => setEdit(null)} onSaved={(r) => { setEdit(null); list.reload(); ctx.bump(); setOpen(r.id); }} />}
    </>
  );
}
function IncidentForm({ meta, initial, onClose, onSaved }: { meta: Meta; initial: any; onClose: () => void; onSaved: (r: any) => void }) {
  const toast = useToast(); const risks = useLoad(() => api.get<any[]>('/risks'), []);
  const fields: FieldSpec[] = [
    { name: 'occurred_on', label: 'Date', type: 'date', required: true, half: true }, { name: 'severity', label: 'Gravité', type: 'select', required: true, half: true, options: Object.entries(meta.severities).map(([value, label]) => ({ value, label: label as string })) },
    { name: 'title', label: 'Intitulé', required: true }, { name: 'description', label: 'Description', type: 'textarea', required: true },
    { name: 'category_id', label: 'Domaine concerné', type: 'select', half: true, options: meta.categories.map((c: any) => ({ value: c.id, label: c.name })) },
    { name: 'department_id', label: 'Département', type: 'select', half: true, options: meta.departments.map((d: any) => ({ value: d.id, label: d.name })), help: meta.restricted ? 'Obligatoire : l’un de vos départements.' : undefined },
    { name: 'people_involved', label: 'Personnes ou services concernés', type: 'textarea' }, { name: 'consequences', label: 'Conséquences', type: 'textarea' }, { name: 'immediate_measures', label: 'Mesures immédiates', type: 'textarea' },
    { name: 'responsible_user_id', label: 'Responsable du traitement (compte)', type: 'select', half: true, options: meta.users.map((u: any) => ({ value: u.id, label: u.full_name })) }, { name: 'responsible_name', label: 'ou fonction / personne', half: true },
    { name: 'resolution_status', label: 'État de résolution', type: 'select', required: true, half: true, options: Object.entries(INC_STATUS).map(([value, label]) => ({ value, label })) },
    { name: 'resolved_on', label: 'Résolu le', type: 'date', half: true, showIf: (v) => ['resolu', 'clos'].includes(v.resolution_status) },
    { name: 'lessons_learned', label: 'Retour d’expérience', type: 'textarea', help: 'Obligatoire pour clore l’incident.' },
    { name: 'risk_id', label: 'Risque relié (existant)', type: 'select', options: (risks.data ?? []).map((r) => ({ value: r.id, label: `${r.code} — ${r.title}` })) },
    { name: 'is_crisis', label: 'Situation de crise (ouvre le journal de crise)', type: 'checkbox' },
  ];
  const init = { ...initial, occurred_on: String(initial.occurred_on ?? '').slice(0, 10), resolved_on: initial.resolved_on ? String(initial.resolved_on).slice(0, 10) : '' };
  return <FormModal open wide onClose={onClose} title={initial.id ? `Modifier ${initial.code}` : 'Déclarer un incident'} fields={fields} initial={init}
    onSubmit={async (p) => { const body = { ...p, crisis_status: initial.crisis_status ?? null, crisis_closed_on: initial.crisis_closed_on ? String(initial.crisis_closed_on).slice(0, 10) : null }; const r = initial.id ? await api.put(`/risks/incidents/${initial.id}`, body) : await api.post('/risks/incidents', body); toast('Incident enregistré.'); onSaved(r); }} />;
}
function IncidentDetail({ ctx, id, onClose, onEdit, onReload }: { ctx: Ctx; id: number; onClose: () => void; onEdit: (i: any) => void; onReload: () => void }) {
  const { can } = useApp(); const toast = useToast(); const M = ctx.meta;
  const d = useLoad(() => api.get(`/risks/incidents/${id}`), [id, ctx.version]);
  const [log, setLog] = useState({ kind: 'decision', text: '' });
  const i = d.data;
  const K: Record<string, string> = { decision: 'Décision', mesure: 'Mesure de réponse', communication: 'Communication', retour_normale: 'Retour à la normale', autre: 'Autre' };
  return (
    <Modal open wide onClose={onClose} title={i ? `${i.code} — ${i.title}` : 'Incident'} footer={i && <>
      {can('risk.write') && !i.risk_id && <Button className="mr-auto" onClick={() => ctx.edit({ title: i.title, description: i.description, origin: 'interne', identified_on: todayISO(), category_ids: i.category_id ? [i.category_id] : [], department_id: i.department_id, consequences: i.consequences },
        { url: `/risks/incidents/${i.id}/create-risk`, title: 'Créer un risque à partir de l’incident', note: 'Le nouveau risque sera relié à l’incident. Évaluez la probabilité et l’impact.' })}>Créer un risque</Button>}
      {can('risk.write') && <Button onClick={() => { onEdit(i); onClose(); }}>Modifier</Button>}<Button onClick={onClose}>Fermer</Button></>}>
      {d.loading || !i ? <Spinner /> : <div className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-2"><Badge tone={SEV_TONE[i.severity]}>Gravité {M.severities[i.severity].toLowerCase()}</Badge><Badge tone="neutral">{INC_STATUS[i.resolution_status]}{i.resolved_on ? ` le ${dfr(String(i.resolved_on).slice(0, 10))}` : ''}</Badge>
          {i.is_crisis && <Badge tone={i.crisis_status === 'retour_normale' ? 'good' : 'bad'}>{i.crisis_status === 'retour_normale' ? `Retour à la normale le ${dfr(String(i.crisis_closed_on).slice(0, 10))}` : 'Crise en cours'}</Badge>}</div>
        <dl className="grid grid-cols-1 gap-2 md:grid-cols-2">{[['Date', dfr(String(i.occurred_on).slice(0, 10))], ['Description', i.description], ['Personnes ou services concernés', i.people_involved], ['Conséquences', i.consequences], ['Mesures immédiates', i.immediate_measures], ['Retour d’expérience', i.lessons_learned]].map(([l, x]) => (
          <div key={l}><dt className="text-[11px] font-medium uppercase text-ink-500">{l}</dt><dd className="whitespace-pre-wrap">{x || <span className="text-ink-400">Non renseigné</span>}</dd></div>))}</dl>
        {i.risk_id && <p>Risque relié : <button className="text-brand-800 underline" onClick={() => ctx.open(i.risk_id)}>ouvrir la fiche</button></p>}
        <div><div className="mb-1 font-medium">Pièces justificatives</div>
          {i.files.length ? <ul className="space-y-1">{i.files.map((f: any) => <li key={f.id}><button className="text-brand-700 underline" onClick={() => downloadBlob(`/api/risks/incidents/${i.id}/files/${f.id}`, f.filename).catch((e) => toast(errorText(e), 'bad'))}>{f.filename}</button> <span className="text-xs text-ink-500">({Math.round(f.size / 1024)} Ko, {dtfr(f.added_at)})</span></li>)}</ul> : <p className="text-ink-500">Aucune pièce.</p>}
          {can('risk.write') && <label className="mt-1 inline-block cursor-pointer text-xs text-brand-700 underline">Ajouter une pièce (PDF, image, Word, Excel)<input type="file" className="hidden" accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const fd = new FormData(); fd.append('file', f); try { await api.post(`/risks/incidents/${i.id}/files`, fd); toast('Pièce ajoutée.'); d.reload(); onReload(); } catch (x) { toast(errorText(x), 'bad'); } }} /></label>}
        </div>
        {i.is_crisis && <div className="rounded-md border border-red-200 p-3"><div className="mb-1 font-medium">Journal de crise</div>
          {i.log.length ? <ol className="space-y-1 border-l-2 border-red-200 pl-3">{i.log.map((l: any) => <li key={l.id}><span className="text-xs text-ink-500">{dtfr(l.at)} · {K[l.kind]} · {l.user_name}</span><div>{l.text}</div></li>)}</ol> : <p className="text-ink-500">Aucune entrée.</p>}
          {can('risk.write') && i.crisis_status !== 'retour_normale' && <div className="mt-2 flex flex-wrap items-end gap-2"><Field label="Type"><Select className="w-44" value={log.kind} onChange={(k) => setLog({ ...log, kind: k })} options={Object.entries(K).map(([value, label]) => ({ value, label }))} /></Field>
            <Field label="Décision, mesure, communication…" className="min-w-0 flex-1"><input className={inputCls} value={log.text} onChange={(e) => setLog({ ...log, text: e.target.value })} /></Field>
            <Button disabled={log.text.trim().length < 3} onClick={async () => { try { await api.post(`/risks/incidents/${i.id}/log`, log); setLog({ kind: 'decision', text: '' }); d.reload(); onReload(); } catch (e) { toast(errorText(e), 'bad'); } }}>Ajouter</Button></div>}
        </div>}
        <details><summary className="cursor-pointer text-xs text-ink-500">Historique des modifications</summary><History rows={i.history} /></details>
      </div>}
    </Modal>
  );
}

// ------------------------------------------------------------ Rapports et historiques
async function downloadBlob(url: string, name?: string, body?: any) {
  const r = await fetch(url, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
  if (!r.ok) { let m = `Erreur ${r.status}`; try { m = (await r.json()).error ?? m; } catch { /* non JSON */ } throw new ApiError(r.status, m); }
  const cd = r.headers.get('content-disposition') || ''; const fn = name ?? decodeURIComponent(cd.match(/filename="([^"]+)"/)?.[1] || 'export');
  const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = fn; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
const endOfMonth = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
function ReportsTab({ ctx }: { ctx: Ctx }) {
  const { can, month, season, seasonId } = useApp(); const toast = useToast(); const M = ctx.meta;
  const [busy, setBusy] = useState<string | null>(null);
  const m0 = month.slice(0, 7) + '-01'; const mo = +m0.slice(5, 7); const q0 = mo - ((mo - 1) % 3);
  const periods: Record<string, [string, string, string]> = {
    mensuel: [m0, endOfMonth(m0), `Rapport mensuel — ${monthLabel(m0)}`],
    trimestriel: [`${m0.slice(0, 4)}-${String(q0).padStart(2, '0')}-01`, endOfMonth(`${m0.slice(0, 4)}-${String(q0 + 2).padStart(2, '0')}-01`), `Rapport trimestriel — T${Math.ceil(mo / 3)} ${m0.slice(0, 4)}`],
    annuel: season ? [season.start_date, season.end_date, `Rapport annuel — saison ${season.label}`] : [`${m0.slice(0, 4)}-01-01`, `${m0.slice(0, 4)}-12-31`, `Rapport annuel — ${m0.slice(0, 4)}`],
  };
  const pdf = async (key: string, etats: string[], p: [string, string, string]) => {
    setBusy(key); try { await downloadBlob('/api/etats/pdf', undefined, { etats, season_id: seasonId ?? null, from: p[0], to: p[1] }); } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(null); }
  };
  const [from, setFrom] = useState(todayISO().slice(0, 8) + '01'); const [to, setTo] = useState(todayISO());
  const hist = useLoad(() => api.get<any[]>('/risks/history' + qs({ from, to })), [from, to, ctx.version]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Rapports de management des risques (PDF)">
          <p className="mb-2 text-xs text-ink-500">Rapports fondés exclusivement sur les données enregistrées. Période : mois et saison choisis en haut de l’écran.</p>
          <div className="space-y-2">{Object.entries(periods).map(([k, p]) => (
            <div key={k} className="flex items-center justify-between gap-2 rounded border border-stone-200 px-3 py-2"><span><span className="font-medium">{p[2]}</span><span className="block text-xs text-ink-500">Du {dfr(p[0])} au {dfr(p[1])}</span></span>
              <Button size="sm" variant="primary" disabled={!!busy} onClick={() => pdf(k, ['risques_rapport'], p)}>{busy === k ? 'Préparation…' : 'Télécharger'}</Button></div>))}</div>
        </Card>
        <Card title="Documents détaillés">
          <div className="space-y-2">{[['risques_cartographie', 'Cartographie complète des risques'], ['risques_registre', 'Registre détaillé'], ['risques_actions', 'Rapport des actions correctives (période : saison)'], ['risques_incidents', 'Rapport des incidents (période : saison)'], ['risques_financiers', 'Rapport des risques financiers']].map(([k, l]) => (
            <div key={k} className="flex items-center justify-between gap-2 rounded border border-stone-200 px-3 py-2"><span className="font-medium">{l}</span>
              <Button size="sm" disabled={!!busy} onClick={() => pdf(k, [k], periods.annuel)} aria-label={`PDF ${l}`}>{busy === k ? 'Préparation…' : 'PDF'}</Button></div>))}
            <div className="flex items-center justify-between gap-2 rounded border border-stone-200 px-3 py-2"><span><span className="font-medium">Export Excel complet</span><span className="block text-xs text-ink-500">Registre, évaluations, plans de traitement, KRI et historique, incidents</span></span>
              <Button size="sm" disabled={!!busy} onClick={async () => { setBusy('xlsx'); try { await downloadBlob('/api/risks/export.xlsx'); } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(null); } }}>Excel</Button></div>
          </div>
          <p className="mt-2 text-xs text-ink-500">D’autres combinaisons sont possibles dans Pilotage &gt; États PDF (groupe « Management des risques »).</p>
        </Card>
      </div>
      {can('settings.manage') && <RiskSettings ctx={ctx} />}
      <Card title="Historique des modifications" actions={<div className="flex gap-2"><input type="date" className={cx(inputCls, 'w-36')} value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" className={cx(inputCls, 'w-36')} value={to} onChange={(e) => setTo(e.target.value)} /></div>}>
        {hist.loading ? <Spinner /> : <History rows={hist.data ?? []} />}
      </Card>
      <p className="text-[11px] text-ink-500">Seuils de criticité actuels : faible 1 à {M.settings.low_max}, modéré {M.settings.low_max + 1} à {M.settings.moderate_max}, élevé {M.settings.moderate_max + 1} à 25.</p>
    </div>
  );
}
function RiskSettings({ ctx }: { ctx: Ctx }) {
  const toast = useToast(); const M = ctx.meta; const [edit, setEdit] = useState<any>(null);
  return (
    <Card title="Paramètres (administrateur)">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-1 text-sm font-medium">Seuils et délais</div>
          <FormInline initial={M.settings} onSave={async (p) => { await api.put('/risks/settings', p); toast('Seuils enregistrés : les niveaux sont recalculés.'); ctx.reloadMeta(); ctx.bump(); }} />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between text-sm font-medium">Catégories de risques <Button size="sm" onClick={() => setEdit({ family: 'autre', active: true })}>Ajouter</Button></div>
          <ul className="divide-y divide-stone-100 text-sm">{M.categories.map((c: any) => <li key={c.id} className="flex items-center gap-2 py-1"><span className="font-mono text-xs">{c.code}</span><span className={cx('flex-1', !c.active && 'text-ink-400 line-through')}>{c.name}</span><span className="text-xs text-ink-500">{M.families[c.family]}</span><button className="text-xs text-brand-700 hover:underline" onClick={() => setEdit(c)}>Modifier</button></li>)}</ul>
        </div>
      </div>
      <p className="mt-3 text-xs text-ink-500">Les droits d’accès au module se règlent dans Administration &gt; Utilisateurs (groupe « Management des risques »).</p>
      {edit && <FormModal open onClose={() => setEdit(null)} title={edit.id ? `Catégorie ${edit.code}` : 'Nouvelle catégorie'} initial={edit}
        fields={[{ name: 'code', label: 'Code', required: true, half: true }, { name: 'family', label: 'Famille', type: 'select', required: true, half: true, options: Object.entries(M.families).map(([value, label]) => ({ value, label: label as string })) },
          { name: 'name', label: 'Nom', required: true }, { name: 'description', label: 'Description', type: 'textarea' }, { name: 'active', label: 'Active', type: 'checkbox' }]}
        onSubmit={async (p) => { if (edit.id) await api.put(`/risks/categories/${edit.id}`, p); else await api.post('/risks/categories', p); toast('Catégorie enregistrée.'); ctx.reloadMeta(); }} />}
    </Card>
  );
}
function FormInline({ initial, onSave }: { initial: any; onSave: (p: any) => Promise<void> }) {
  const [v, setV] = useState({ low_max: initial.low_max, moderate_max: initial.moderate_max, review_months: initial.review_months, action_warning_days: initial.action_warning_days });
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setV({ low_max: initial.low_max, moderate_max: initial.moderate_max, review_months: initial.review_months, action_warning_days: initial.action_warning_days }), [initial]);
  const F = (k: keyof typeof v, l: string, h?: string) => <Field label={l} help={h}><input type="number" className={inputCls} value={v[k]} onChange={(e) => setV({ ...v, [k]: Number(e.target.value) })} /></Field>;
  return (
    <div className="grid grid-cols-2 gap-2 text-sm">
      {F('low_max', 'Faible : jusqu’à', `Faible = 1 à ${v.low_max}`)}{F('moderate_max', 'Modéré : jusqu’à', `Élevé = ${v.moderate_max + 1} à 25`)}
      {F('review_months', 'Réévaluation (mois)')}{F('action_warning_days', 'Alerte d’échéance (jours)')}
      {err && <p className="col-span-2 text-xs text-red-700">{err}</p>}
      <div className="col-span-2"><Button variant="primary" size="sm" onClick={async () => { setErr(null); try { await onSave(v); } catch (e) { setErr(errorText(e)); } }}>Enregistrer les seuils</Button></div>
    </div>
  );
}
