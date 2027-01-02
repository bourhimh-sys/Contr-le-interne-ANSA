// 1. Tableau de bord du Store : indicateurs, points à traiter et graphiques (une mesure par graphique, jamais de double échelle).
import { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, qs } from '../../lib/api';
import { useApp, useLoad } from '../../lib/hooks';
import { Card, Empty, ErrorBox, Spinner, cx } from '../../components/ui';
import { dfr, mad, monthLabel, monthShort, num, pct } from '../../lib/format';
import { FilterBar, Muted, NC, State, Table, Tip, filterQs, int, plural, useFilters, useStore } from './shared';

const C = { mark: '#2f7a55', grid: '#ece9e4', axis: '#66706b' };
const axis = { tick: { fontSize: 11, fill: C.axis }, tickLine: false, axisLine: { stroke: C.grid } };
const short = (v: number) => (Math.abs(v) >= 10000 ? `${num(v / 1000, 1)} k` : num(v, 0));
const Box = ({ title, rows }: { title: ReactNode; rows: [string, ReactNode][] }) => <div className="rounded-md border border-stone-200 bg-white px-3 py-2 text-xs shadow"><div className="mb-1 font-medium text-ink-900">{title}</div>{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 text-ink-600"><span>{k}</span><b className="font-medium tabular-nums text-ink-900">{v}</b></div>)}</div>;

export function Kpi({ label, value, hint, tone, to, tip }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'bad' | 'warn'; to?: string; tip?: ReactNode }) {
  const body = <><div className="flex items-start justify-between gap-1"><span className="text-xs font-medium text-ink-500">{label}</span>{tip && <Tip>{tip}</Tip>}</div><div className={cx('mt-1 text-lg font-semibold', tone === 'bad' ? 'text-red-700' : tone === 'warn' ? 'text-amber-700' : 'text-ink-900')}>{value}</div>{hint && <div className="mt-0.5 text-[11px] text-ink-500">{hint}</div>}</>;
  const cls = 'block rounded-lg border border-stone-200 bg-white p-3'; return to ? <Link to={to} className={cx(cls, 'hover:border-brand-500')}>{body}</Link> : <div className={cls}>{body}</div>;
}
/** Évolution sur douze mois. Les mois sans donnée (avant la mise en service) restent vides : ils ne valent pas zéro. */
export function Monthly({ rows, k, name, area }: { rows: any[]; k: 'net' | 'margin' | 'stock_value'; name: string; area?: boolean }) {
  const data = rows.map((r) => ({ ...r, v: r[k] == null ? null : r[k] / 100, x: monthShort(r.month) })); if (!data.some((d) => d.v != null)) return <Empty>Aucune opération enregistrée.</Empty>;
  const tip = <Tooltip cursor={area ? { stroke: C.axis } : { fill: '#f5f5f4' }} content={({ active, payload }: any) => (active && payload?.[0] ? <Box title={monthLabel(payload[0].payload.month)} rows={[[name, payload[0].payload[k] == null ? 'Données manquantes' : mad(payload[0].payload[k])], ...(k === 'stock_value' ? [['Unités', int(payload[0].payload.stock_units)] as [string, ReactNode]] : k === 'net' ? [['Unités vendues', int(payload[0].payload.units)] as [string, ReactNode]] : [])]} /> : null)} />;
  const common = <><CartesianGrid stroke={C.grid} vertical={false} /><XAxis dataKey="x" {...axis} interval={1} /><YAxis {...axis} axisLine={false} width={48} tickFormatter={short} />{tip}</>;
  return <div role="img" aria-label={`${name} par mois`}><ResponsiveContainer width="100%" height={220}>{area
    ? <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>{common}<Area isAnimationActive={false} type="linear" dataKey="v" name={name} stroke={C.mark} strokeWidth={2} fill={C.mark} fillOpacity={0.1} dot={{ r: 4, fill: C.mark, fillOpacity: 1, stroke: '#fff', strokeWidth: 2 }} activeDot={{ r: 5 }} /></AreaChart>
    : <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>{common}<ReferenceLine y={0} stroke={C.axis} strokeWidth={1} /><Bar isAnimationActive={false} dataKey="v" name={name} fill={C.mark} maxBarSize={24} radius={[4, 4, 0, 0]} /></BarChart>}</ResponsiveContainer></div>;
}
/** Classement horizontal : nom, barre, valeur. */
export function Ranked({ rows, empty }: { rows: { key: any; name: string; sub?: string; value: number; text: string; title?: string }[]; empty: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>; const max = Math.max(...rows.map((r) => r.value), 1);
  return <ul className="space-y-2.5">{rows.map((r) => <li key={r.key} title={r.title}><div className="flex justify-between gap-3 text-sm"><span className="min-w-0 truncate text-ink-900">{r.name} {r.sub && <Muted>{r.sub}</Muted>}</span><span className="shrink-0 tabular-nums text-ink-700">{r.text}</span></div><div className="mt-1 h-2 rounded-sm bg-stone-100"><div className="h-2 rounded-r" style={{ width: `${Math.max(0, (r.value / max) * 100)}%`, background: C.mark }} /></div></li>)}</ul>;
}

export default function StoreDashboard() {
  const { can } = useApp(); const { meta } = useStore(); const [f, setF] = useFilters(); const d = useLoad<any>(() => api.get('/store/dashboard' + qs(filterQs(f))), [JSON.stringify(filterQs(f))]); const alerts = useLoad<any[]>(() => api.get('/store/alerts'), []);
  const D = d.data; const money = can('store.finance.read'); const seeStock = ['store.stock', 'store.manage', 'store.purchase', 'store.finance.read', 'store.validate'].some(can);
  const delta = (cur: number, prev: number, has: boolean) => { if (!has || !prev) return 'pas de comparaison disponible'; if (D.period.to > meta.today) return `période en cours ; précédente : ${mad(prev)}`; const p = ((cur - prev) / Math.abs(prev)) * 100; return `${p > 0 ? '+' : ''}${num(p, 1)} % par rapport à la période précédente`; };
  const todo: [number, string, string][] = D ? ([
    [D.purchase_orders.to_validate, 'commande(s) fournisseur à valider', '/store/achats'], [D.purchase_orders.to_place, 'commande(s) validée(s) à passer au fournisseur', '/store/achats'], [D.purchase_orders.late, 'livraison(s) fournisseur en retard', '/store/achats'], [D.todo.receptions, 'réception(s) à contrôler et valider', '/store/achats?vue=receptions'], [D.todo.to_pay ?? 0, 'versement(s) fournisseur à faire', '/store/achats'],
    [D.todo.orders_new, 'commande(s) client à confirmer', '/store/commandes'], [D.todo.orders_ready, 'commande(s) client à préparer ou remettre', '/store/commandes'], [D.todo.returns_to_check, 'produit(s) retourné(s) à contrôler', '/store/retours'], [D.todo.inventories, 'inventaire(s) à valider', '/store/inventaires'],
  ] as [number, string, string][]).filter((x) => x[0] > 0) : [];
  return (
    <>
      <FilterBar value={f} onChange={setF}>{D && <span className="ml-auto self-center text-xs text-ink-500">Du {dfr(D.period.from)} au {dfr(D.period.to)}</span>}</FilterBar>
      {d.error ? <ErrorBox error={d.error} onRetry={d.reload} /> : !D ? <Spinner /> : (
        <div className={cx('space-y-4', d.loading && 'opacity-60')}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {money && <Kpi label="Chiffre d’affaires net" value={mad(D.sales.net)} hint={delta(D.sales.net, D.previous.net, D.previous.has_data)} to="/store/rentabilite" tip="Ventes brutes − remises − retours de la période. Les ventes annulées sont exclues." />}
            <Kpi label="Nombre de ventes" value={int(D.sales.count)} hint={`${plural(D.sales.units, 'unité vendue', 'unités vendues')}, retours déduits`} to={can('store.sell') || money ? '/store/ventes-detail?vue=journal' : undefined} />
            {money && <Kpi label="Panier moyen" value={D.sales.basket_cents == null ? NC() : mad(D.sales.basket_cents)} tip="Montant net moyen d’une vente, avant retours." />}
            {money && <Kpi label="Marge brute" value={D.sales.count || D.sales.returns ? mad(D.sales.margin_cents) : NC()} hint={D.sales.on_sales_pct == null ? undefined : `taux de marque ${pct(D.sales.on_sales_pct)} · sur coût ${pct(D.sales.on_cost_pct)}`} to="/store/rentabilite" tip="Chiffre d’affaires net − coût des marchandises vendues. Ce n’est pas le bénéfice : les autres charges du Store sont déduites dans « Analyse et rentabilité »." />}
            {money && <Kpi label="Valeur du stock" value={mad(D.stock_value_cents)} hint={D.quarantine.qty ? `+ ${mad(D.quarantine.value)} de retours à contrôler` : 'au coût, aujourd’hui'} to="/store/stock-detail" />}
            <Kpi label="Références produits" value={int(D.stock.references)} hint={`${plural(D.stock.variants, 'variante')} en vente`} to="/store/catalogue" />
            <Kpi label="Unités en stock" value={int(D.stock.units)} tone={D.stock.negative ? 'bad' : undefined} hint={D.stock.negative ? `${plural(D.stock.negative, 'stock négatif', 'stocks négatifs')}` : undefined} to={seeStock ? '/store/stock-detail' : undefined} />
            <Kpi label="Produits en rupture" value={int(D.stock.out_products)} tone={D.stock.out_products ? 'bad' : undefined} hint={`${plural(D.stock.out_variants, 'variante épuisée', 'variantes épuisées')}`} to={seeStock ? '/store/stock-detail?etat=rupture' : undefined} />
            <Kpi label="Sous le seuil minimum" value={int(D.stock.below_min)} tone={D.stock.below_min ? 'warn' : undefined} hint={`${int(D.stock.near_min)} proche(s) du seuil`} to={seeStock ? '/store/stock-detail?vue=reappro' : undefined} />
            <Kpi label="Commandes fournisseurs en attente" value={int(D.purchase_orders.awaiting)} tone={D.purchase_orders.late ? 'warn' : undefined} hint={D.purchase_orders.late ? `dont ${D.purchase_orders.late} en retard de livraison` : 'à réceptionner'} to={seeStock ? '/store/achats' : undefined} />
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card title="À traiter">{todo.length ? <ul className="space-y-1.5 text-sm">{todo.map(([n, t, to]) => <li key={t}><Link to={to} className="text-brand-800 hover:underline"><b className="tabular-nums">{n}</b> {t}</Link></li>)}</ul> : <p className="text-sm text-ink-500">Rien en attente.</p>}</Card>
            <Card title="Alertes de stock" className="lg:col-span-2" actions={seeStock && <Link className="text-xs text-brand-700 underline" to="/store/stock-detail?vue=alertes">Toutes les alertes</Link>}>
              {alerts.error ? <ErrorBox error={alerts.error} /> : !alerts.data?.length ? <p className="text-sm text-ink-500">Aucune alerte.</p> : <ul className="space-y-1.5 text-sm">{alerts.data.slice(0, 6).map((a) => <li key={a.key} className="flex flex-col items-start gap-1 sm:flex-row sm:gap-2"><State kind="stock" value={a.type === 'seuil' ? 'sous_seuil' : a.type === 'inventaire' || a.type === 'commande' ? 'approche' : a.type}>{a.label}</State><span className="min-w-0">{a.reason}</span></li>)}</ul>}
            </Card>
          </div>
          {money ? <>
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
              <Card title="Évolution mensuelle des ventes (MAD)"><Monthly rows={D.series} k="net" name="Chiffre d’affaires net" /></Card>
              <Card title="Évolution de la marge brute (MAD)"><Monthly rows={D.series} k="margin" name="Marge brute" /></Card>
              <Card title="Évolution de la valeur du stock (MAD)"><Monthly rows={D.series} k="stock_value" name="Valeur du stock en fin de mois" area /></Card>
            </div>
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
              <Card title="Ventes par catégorie"><Ranked empty="Aucune vente sur la période." rows={D.categories.map((c: any) => ({ key: c.key, name: c.name, value: c.net, text: mad(c.net), title: `${int(c.units)} unités, marge ${mad(c.margin_cents)}` }))} /></Card>
              <Card title="Produits les plus vendus"><Ranked empty="Aucune vente sur la période." rows={D.top.map((p: any) => ({ key: p.sku, name: p.name, sub: p.sku, value: p.units, text: plural(p.units, 'unité'), title: mad(p.net) }))} /></Card>
              <Card title="Produits les moins vendus"><Ranked empty="Aucun produit en vente." rows={D.flop.map((p: any) => ({ key: p.sku, name: p.name, sub: p.sku, value: p.units, text: plural(p.units, 'unité'), title: mad(p.net) }))} /></Card>
            </div>
            <details className="rounded-lg border border-stone-200 bg-white"><summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-ink-900">Chiffres des graphiques</summary><div className="p-4 pt-0"><Table head={[{ h: 'Mois' }, { h: 'Unités', r: true }, { h: 'CA net', r: true }, { h: 'Marge brute', r: true }, { h: 'Valeur du stock', r: true }]} rows={D.series.map((m: any) => [monthLabel(m.month), int(m.units), mad(m.net), mad(m.margin), mad(m.stock_value)])} /></div></details>
          </> : <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card title="Produits les plus vendus"><Ranked empty="Aucune vente sur la période." rows={D.top.map((p: any) => ({ key: p.sku, name: p.name, sub: p.sku, value: p.units, text: plural(p.units, 'unité') }))} /></Card>
            <Card title="À réapprovisionner"><Table head={[{ h: 'Article' }, { h: 'Stock', r: true }, { h: 'Situation' }]} rows={D.low.map((r: any) => [r.label, int(r.qty), <State key="s" kind="stock" value={r.state} />])} empty="Aucun article sous son seuil." /></Card>
          </div>}
        </div>
      )}
    </>
  );
}
