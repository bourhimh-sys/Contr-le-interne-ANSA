import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, LineChart, ReferenceLine } from 'recharts';
import { api, qs } from '../lib/api';
import { useApp, useLoad } from '../lib/hooks';
import { Badge, Card, Empty, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { ArchivesCard } from './Archives';
import { KpiCard, kpiDisplay, periodLabel } from '../components/Kpi';
import { dfr, mad, monthLabel, monthShort, num } from '../lib/format';
import { useClubLogo } from '../lib/logo';
import { PendingCard } from './expense-control';
import { useNavigate } from 'react-router-dom';

// Synthèse du management des risques sur le tableau de bord principal
function RiskWidget() {
  const d = useLoad(() => api.get('/risks/dashboard'), []); const nav = useNavigate();
  if (d.loading || d.error || !d.data) return null;
  const c = d.data.counts; const notifs = d.data.notifications.filter((n: any) => n.severity !== 'info').slice(0, 4);
  return (
    <Card className="mt-4" title="Management des risques" actions={<Link to="/risques/tableau-de-bord" className="text-xs text-brand-700 underline">Ouvrir le module</Link>}>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="grid grid-cols-3 gap-2 text-center lg:col-span-1">
          {[['Élevés', c.eleve, 'text-red-700', 'eleve'], ['Modérés', c.modere, 'text-amber-700', 'modere'], ['Faibles', c.faible, 'text-emerald-700', 'faible']].map(([l, v, cls, k]) => (
            <button key={l as string} className="rounded-md border border-stone-200 p-2 hover:border-brand-300" onClick={() => nav(`/risques/registre?level=${k}`)}><div className={`text-2xl font-semibold ${cls}`}>{v as number}</div><div className="text-[11px] uppercase text-ink-500">{l as string}</div></button>))}
          <div className="col-span-3 text-xs text-ink-500">{c.total} risque(s) suivi(s) · {c.actions_retard} action(s) en retard · {c.alertes_actives} alerte(s) active(s)</div>
        </div>
        <ul className="divide-y divide-stone-100 lg:col-span-2">{notifs.length ? notifs.map((n: any, i: number) => (
          <li key={i} className="flex items-start gap-2 py-1.5 text-sm"><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.severity === 'haute' ? 'bg-red-600' : 'bg-amber-500'}`} /><span><span className="font-medium">{n.title}</span><span className="block text-xs text-ink-500">{n.detail}</span></span></li>))
          : <li className="py-1.5 text-sm text-ink-500">Aucune alerte de risque.</li>}</ul>
      </div>
    </Card>
  );
}

// Synthèse du Store officiel : mêmes chiffres que son tableau de bord, visible seulement s'il est en service
function StoreWidget() {
  const d = useLoad(() => api.get('/store/summary'), []); const s = d.data; if (!s?.initialized) return null;
  const cells: [string, string, string][] = [['Chiffre d’affaires net du mois', mad(s.net), `${num(s.count, 0)} vente(s)`], ['Marge brute du mois', s.on_sales_pct == null ? 'Non calculable' : mad(s.margin_cents), s.on_sales_pct == null ? 'aucune vente' : `${num(s.on_sales_pct, 1)} % du chiffre d’affaires`], ['Valeur du stock', mad(s.stock_value_cents), `${num(s.stock_units, 0)} unité(s), au coût`], ['À réapprovisionner', num(s.to_replenish, 0), 'article(s) au seuil ou épuisé(s)']];
  return (
    <Card className="mt-4" title={s.store_name} actions={<Link to="/store" className="text-xs text-brand-700 underline">Ouvrir le Store</Link>}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{cells.map(([l, v, h]) => <div key={l}><div className="text-xs text-ink-500">{l}</div><div className="text-lg font-semibold text-ink-900">{v}</div><div className="text-[11px] text-ink-500">{h}</div></div>)}</div>
    </Card>
  );
}

const C = { rec: '#2f7a55', dep: '#b4553a', bud: '#9aa5a0', line: '#1a4f36', grid: '#ece9e4' };
const kfmt = (v: number) => (Math.abs(v) >= 1e6 ? `${num(v / 1e6, 1)} M` : Math.abs(v) >= 1e3 ? `${num(v / 1e3, 0)} k` : num(v, 0));
const tt = (v: any) => (v == null ? 'Données manquantes' : `${num(v, 0)} MAD`);

export default function Dashboard() {
  const { seasonId, month, season, me, can } = useApp(); const logo = useClubLogo();
  const { data, error, loading, reload } = useLoad(() => (seasonId ? api.get('/dashboard' + qs({ season_id: seasonId, month })) : Promise.resolve(null)), [seasonId, month]);
  if (!seasonId) return <><PageHeader logo={logo} title={`Tableau de bord — ${me?.club?.name ?? ''}`} /><Empty>Aucune saison n'est paramétrée. <Link className="underline" to="/parametres">Créer une saison</Link>.</Empty>{can('risk.read') && <RiskWidget />}</>;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (loading || !data) return <Spinner />;
  const k = (c: string) => data.items.find((i: any) => i.definition.code === c);
  const pm = periodLabel(data.periods.mensuel), pc = periodLabel(data.periods.cumul);
  const f1 = k('F1'), f3 = k('F3'), f4 = k('F4'), f5 = k('F5'), f7 = k('F7'), s1 = k('S1');
  const sp = data.sport?.cumul; const u = data.updated;
  const exMissing = f3?.mensuel.status === 'donnees_manquantes' && String(f3?.mensuel.reason).startsWith('Aucune dépense');
  const latest = (...ds: (string | null)[]) => ds.filter(Boolean).sort().pop() ?? null;
  const series = data.series.map((s: any) => ({ ...s, label: monthShort(s.month) + (s.complete ? '' : '*') }));
  const incomplete = data.series.filter((s: any) => !s.complete).length;

  return (
    <>
      <PageHeader logo={logo} title={`Tableau de bord — ${me?.club?.name ?? ''}`} subtitle={`${monthLabel(data.month)} · saison ${season?.label} · calculé le ${new Date(data.computed_at).toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca' })}`} />
      {can('finance.read') && <PendingCard />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard title="Trésorerie disponible" item={f1} value={kpiDisplay(f1)} status={f1?.cumul.status} reason={f1?.cumul.reason} reserves={f1?.cumul.reserves} period={`au ${dfr(data.asOf)}`} updated={latest(u.receipts, u.payments, u.movements)} to="/tresorerie"
          sub={f1?.cumul.details ? `dont ${mad(f1.cumul.details.indisponible_cents, { compact: true })} indisponibles déduits` : undefined} tone={f1?.cumul.value < 0 ? 'bad' : null} />
        <KpiCard title="Recettes encaissées du mois" value={f4?.mensuel.status === 'ok' ? mad(f4.mensuel.details.encaissements_cents, { compact: true }) : 'Données manquantes'} status={f4?.mensuel.status} reason={f4?.mensuel.reason} period={pm} updated={u.receipts} to="/recettes" item={k('F2')} />
        <KpiCard title="Dépenses comptabilisées du mois" value={exMissing ? 'Données manquantes' : f3?.mensuel.details ? mad(f3.mensuel.details.comptabilisees_cents, { compact: true }) : '—'} status={exMissing ? 'donnees_manquantes' : 'ok'} reason={f3?.mensuel.reason}
          sub={f3?.mensuel.details ? `engagées ${mad(f3.mensuel.details.engagees_cents, { compact: true })} · payées ${mad(f3.mensuel.details.payees_cents, { compact: true })}` : undefined} period={pm} updated={u.expenses} to="/depenses" item={f3} />
        <KpiCard title="Résultat de trésorerie du mois" item={f4} value={kpiDisplay(f4, 'mensuel')} status={f4?.mensuel.status} reason={f4?.mensuel.reason} reserves={f4?.mensuel.reserves} period={pm} updated={latest(u.receipts, u.payments)} to="/tresorerie" tone={f4?.mensuel.value < 0 ? 'bad' : null} />
        <KpiCard title="Budget de dépenses consommé" item={f3} value={kpiDisplay(f3)} status={f3?.cumul.status} reason={f3?.cumul.reason} period={pc} updated={u.budget} to="/budget" sub={f3?.target ? `objectif ${num(f3.target.value)} %` : 'aucun objectif approuvé'} />
        <KpiCard title="Créances restant à recouvrer" value={mad(data.receivables.rest, { compact: true })} sub={`${data.receivables.n} créance(s) ouverte(s)`} period={`au ${dfr(data.asOf)}`} to="/recettes" updated={u.receipts} item={k('F6')} />
        <KpiCard title="Dettes échues impayées" item={f7} value={kpiDisplay(f7)} status={f7?.cumul.status} reserves={f7?.cumul.reserves} period={`au ${dfr(data.asOf)}`} updated={u.payments} to="/depenses" tone={f7?.cumul.value > 0 ? 'bad' : null}
          sub={f7?.cumul.details ? `${f7.cumul.details.nombre_creanciers} créancier(s)` : undefined} />
        <KpiCard title="Masse salariale / recettes" item={f5} value={kpiDisplay(f5)} status={f5?.cumul.status} reason={f5?.cumul.reason} period={pc} updated={u.expenses} to="/kpi" sub={f5?.target ? `objectif ${num(f5.target.value)} %` : undefined} />
        <KpiCard title="Résultats sportifs" item={s1} value={s1?.cumul.status === 'ok' ? `${num(s1.cumul.display)} pt/match` : kpiDisplay(s1)} status={s1?.cumul.status} reason={s1?.cumul.reason} period={pc} updated={u.matches} to="/sport"
          sub={sp ? `${sp.matchs} m. · ${sp.victoires}V ${sp.nuls}N ${sp.defaites}D · ${sp.points} pts` : undefined} />
        <KpiCard title="Alertes à traiter" value={String(data.alert_count)} to="/alertes" sub={`${data.alerts.filter((a: any) => a.priority === 'haute').length} de priorité haute`} tone={data.alert_count ? 'bad' : null} />
      </div>
      {can('store.finance.read') && <StoreWidget />}
      {can('risk.write') || can('risk.read') ? <RiskWidget /> : null}
      {incomplete > 0 && <p className="mt-2 text-xs text-ink-500">* Mois dont la saisie n'est pas déclarée complète : valeurs provisoires.</p>}

      <div className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Encaissements et décaissements mensuels">
          <ResponsiveContainer width="100%" height={240}>
            <ComposedChart data={series} margin={{ left: 0, right: 8, top: 4 }}>
              <CartesianGrid stroke={C.grid} vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={kfmt} tick={{ fontSize: 11 }} width={48} />
              <Tooltip formatter={tt} /><Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar isAnimationActive={false} dataKey="encaissements" name="Encaissements" fill={C.rec} radius={[2, 2, 0, 0]} />
              <Bar isAnimationActive={false} dataKey="decaissements" name="Décaissements" fill={C.dep} radius={[2, 2, 0, 0]} />
              <Line isAnimationActive={false} dataKey="depenses_comptabilisees" name="Dépenses comptabilisées" stroke={C.line} strokeDasharray="4 3" dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </Card>
        <Card title="Budget prévu et réalisé (dépenses comptabilisées)">
          {series.some((s: any) => s.budget_depenses != null) ? (
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={series} margin={{ left: 0, right: 8, top: 4 }}>
                <CartesianGrid stroke={C.grid} vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={kfmt} tick={{ fontSize: 11 }} width={48} />
                <Tooltip formatter={tt} /><Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar isAnimationActive={false} dataKey="budget_depenses" name="Budget" fill={C.bud} radius={[2, 2, 0, 0]} />
                <Bar isAnimationActive={false} dataKey="depenses_comptabilisees" name="Réalisé" fill={C.dep} radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : <Empty>Aucun budget approuvé pour la saison.</Empty>}
        </Card>
        <Card title="Évolution de la trésorerie disponible (fin de mois)">
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={series} margin={{ left: 0, right: 8, top: 4 }}>
              <CartesianGrid stroke={C.grid} vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tickFormatter={kfmt} tick={{ fontSize: 11 }} width={48} />
              <Tooltip formatter={tt} /><ReferenceLine y={0} stroke="#b4553a" strokeDasharray="2 2" />
              <Line isAnimationActive={false} dataKey="tresorerie" name="Trésorerie" stroke={C.line} strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        </Card>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Breakdown title="Recettes encaissées par source (cumul)" rows={data.by_source.map((r: any) => ({ name: r.name, v: r.encaisse }))} color={C.rec} />
          <Breakdown title="Dépenses comptabilisées par catégorie (cumul)" rows={data.by_category.map((r: any) => ({ name: r.name, v: r.comptabilise }))} color={C.dep} />
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <ArchivesCard />
        <Card title="Synthèse sportive et formation" actions={<Link className="text-xs text-brand-700 hover:underline" to="/sport">Détail</Link>}>
          {sp ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <dt className="text-ink-500">Équipe</dt><dd className="text-right">{sp.equipe}</dd>
              <dt className="text-ink-500">Bilan</dt><dd className="text-right tabular-nums">{sp.victoires} V · {sp.nuls} N · {sp.defaites} D</dd>
              <dt className="text-ink-500">Buts</dt><dd className="text-right tabular-nums">{sp.buts_marques} – {sp.buts_encaisses}</dd>
              {['S2', 'S3', 'S4', 'Y2'].map((c) => k(c) && <div key={c} className="contents"><dt className="text-ink-500">{k(c).definition.name}</dt><dd className="text-right tabular-nums">{kpiDisplay(k(c))}</dd></div>)}
            </dl>
          ) : <Empty>Aucune équipe de référence.</Empty>}
        </Card>
        <Card title="Alertes prioritaires" actions={<Link className="text-xs text-brand-700 hover:underline" to="/alertes">Toutes</Link>} className="xl:col-span-2">
          {data.alerts.length ? (
            <ul className="divide-y divide-stone-100">
              {data.alerts.map((a: any) => (
                <li key={a.id} className="flex items-start gap-3 py-2 text-sm"><Badge status={a.priority} /><span className="flex-1">{a.reason}</span><span className="whitespace-nowrap text-xs text-ink-500">{a.responsible_name ?? '—'} · {dfr(a.due_date)}</span></li>
              ))}
            </ul>
          ) : <Empty>Aucune alerte ouverte.</Empty>}
          {data.late_actions.length > 0 && (
            <div className="mt-3 border-t border-stone-100 pt-3">
              <div className="mb-1 text-xs font-semibold text-ink-600">Actions en retard</div>
              <ul className="space-y-1 text-sm">{data.late_actions.map((a: any) => <li key={a.id} className="flex justify-between gap-2"><span>{a.is_corrective && <Badge tone="info">Corrective</Badge>} {a.title}</span><span className="whitespace-nowrap text-xs text-red-700">{a.responsible} · {dfr(a.due_date)}</span></li>)}</ul>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function Breakdown({ title, rows, color }: { title: string; rows: { name: string; v: number }[]; color: string }) {
  const total = rows.reduce((s, r) => s + r.v, 0);
  return (
    <Card title={title}>
      {!rows.length ? <Empty>Aucune donnée.</Empty> : (
        <ul className="space-y-2">
          {rows.slice(0, 7).map((r) => (
            <li key={r.name} className="text-xs">
              <div className="flex justify-between gap-2"><span className="min-w-0 truncate" title={r.name}>{r.name}</span><span className="shrink-0 whitespace-nowrap tabular-nums text-ink-600">{mad(r.v, { compact: true })} · {num((r.v / total) * 100, 1)} %</span></div>
              <div className="mt-1 h-1.5 rounded bg-stone-100"><div className="h-1.5 rounded" style={{ width: `${(r.v / total) * 100}%`, background: color }} /></div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
