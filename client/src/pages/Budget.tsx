import { Fragment, useEffect, useMemo, useState } from 'react';
import { api, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { DeleteLink } from '../lib/deletion';
import { useRef_, opts } from '../lib/refs';
import { Badge, Button, Card, Empty, ErrorBox, PageHeader, Select, Spinner, Tabs, useConfirm, inputCls, cx } from '../components/ui';
import { FormModal } from '../components/FormModal';
import { centsToInput, dfr, mad, monthShort, parseMad, pct, monthLabel, num } from '../lib/format';

export default function Budget() {
  const { seasonId, can, season } = useApp();
  const [tab, setTab] = useState('saisie');
  const budgets = useLoad(() => (seasonId ? api.get('/budgets' + qs({ season_id: seasonId })) : Promise.resolve([])), [seasonId]);
  const [versionId, setVersionId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  useEffect(() => {
    const all = (budgets.data ?? []).flatMap((b: any) => (b.versions ?? []).map((v: any) => ({ ...v, budget_id: b.id })));
    if (!all.find((v: any) => v.id === versionId)) setVersionId(all[0]?.id ?? null);
  }, [budgets.data]); // eslint-disable-line
  if (!seasonId) return <Empty>Sélectionnez ou créez une saison.</Empty>;

  return (
    <>
      <PageHeader title="Budget prévisionnel" subtitle={`Saison ${season?.label ?? ''} · versions successives, approbation et comparaison avec le réalisé`}
        actions={can('budget.write') && <Button variant="primary" onClick={() => setCreating(true)}>Nouveau budget</Button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'saisie', label: 'Saisie et versions' }, { value: 'comparaison', label: 'Budget / réalisé' }]} />
      {budgets.error && <ErrorBox error={budgets.error} />}
      {tab === 'saisie' && (budgets.loading ? <Spinner /> : !budgets.data?.length ? <Empty>Aucun budget pour cette saison.</Empty> : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[280px_1fr]">
          <Card title="Budgets et versions" pad={false}>
            <ul className="divide-y divide-stone-100">
              {budgets.data.map((b: any) => (
                <li key={b.id} className="px-3 py-2">
                  <div className="flex items-center justify-between"><span className="text-sm font-medium">{b.name} <DeleteLink entity="budgets" id={b.id} onDone={budgets.reload} /></span>
                    {can('budget.write') && b.versions?.[0]?.status === 'approuve' && <ReviseButton budget={b} onDone={budgets.reload} />}</div>
                  <ul className="mt-1 space-y-0.5">
                    {b.versions?.map((v: any) => (
                      <li key={v.id}><button onClick={() => setVersionId(v.id)} className={cx('flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-xs', versionId === v.id ? 'bg-brand-50 text-brand-800' : 'hover:bg-stone-50')}>
                        <span>Version {v.version_no}</span><Badge status={v.status} /></button></li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </Card>
          {versionId ? <VersionEditor key={versionId} versionId={versionId} onChanged={budgets.reload} /> : <Empty>Choisissez une version.</Empty>}
        </div>
      ))}
      {tab === 'comparaison' && <Comparison />}
      <FormModal open={creating} onClose={() => setCreating(false)} title="Nouveau budget" fields={[{ name: 'name', label: 'Intitulé', required: true, placeholder: 'Budget général' }]}
        onSubmit={async (p) => { const r = await api.post('/budgets', { ...p, season_id: seasonId }); toast('Budget créé (version 1 en brouillon).'); await budgets.reload(); setVersionId(r.version_id); }} />
    </>
  );
}

function ReviseButton({ budget, onDone }: { budget: any; onDone: () => void }) {
  const confirm = useConfirm(); const toast = useToast();
  return <Button size="sm" variant="ghost" onClick={async () => {
    const r = await confirm({ title: 'Réviser le budget', message: 'Une nouvelle version en brouillon sera créée à partir de la dernière version approuvée. La version approuvée reste en vigueur jusqu\'à l\'approbation de la révision.', reason: 'required', reasonLabel: 'Motif de la révision (obligatoire)', confirmLabel: 'Créer la révision' });
    if (!r.ok) return;
    try { await api.post(`/budgets/${budget.id}/revise`, { reason: r.reason }); toast('Révision créée.'); onDone(); } catch (e) { toast(errorText(e), 'bad'); }
  }}>Réviser</Button>;
}

type Row = { key: string; category_id: number; department_id: number | null; months: string[] };

function VersionEditor({ versionId, onChanged }: { versionId: number; onChanged: () => void }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const v = useLoad(() => api.get(`/budget-versions/${versionId}`), [versionId]);
  const cats = useRef_('/categories'); const deps = useRef_('/departments');
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const months: string[] = v.data?.months ?? [];
  useEffect(() => {
    if (!v.data || !cats.length) return;
    const map = new Map<string, Row>();
    for (const l of v.data.lines) {
      const key = `${l.category_id}|${l.department_id ?? ''}`;
      if (!map.has(key)) map.set(key, { key, category_id: l.category_id, department_id: l.department_id, months: months.map(() => '') });
      map.get(key)!.months[months.indexOf(l.month)] = centsToInput(l.amount_cents);
    }
    for (const c of cats.filter((c) => c.active)) if (![...map.values()].some((r) => r.category_id === c.id)) map.set(`${c.id}|`, { key: `${c.id}|`, category_id: c.id, department_id: null, months: months.map(() => '') });
    const order = new Map(cats.map((c, i) => [c.id, i]));
    setRows([...map.values()].sort((a, b) => (order.get(a.category_id) ?? 0) - (order.get(b.category_id) ?? 0)));
    setDirty(false);
  }, [v.data, cats]); // eslint-disable-line
  if (v.error) return <ErrorBox error={v.error} />;
  if (v.loading || !v.data) return <Spinner />;
  const editable = can('budget.write') && ['brouillon', 'rejete'].includes(v.data.status);
  const cat = (id: number) => cats.find((c) => c.id === id);
  const cents = (s: string) => { const c = parseMad(s); return c == null || Number.isNaN(c) ? 0 : c; };
  const invalid = rows.some((r) => r.months.some((m) => m && Number.isNaN(parseMad(m))));
  const totalOf = (r: Row) => r.months.reduce((s, m) => s + cents(m), 0);
  const sumKind = (k: string) => rows.filter((r) => cat(r.category_id)?.kind === k).reduce((s, r) => s + totalOf(r), 0);
  const monthKind = (k: string, i: number) => rows.filter((r) => cat(r.category_id)?.kind === k).reduce((s, r) => s + cents(r.months[i]), 0);
  const update = (key: string, fn: (r: Row) => Row) => { setRows((rs) => rs.map((r) => (r.key === key ? fn(r) : r))); setDirty(true); };

  const save = async () => {
    if (invalid) return toast('Certains montants sont invalides.', 'bad');
    const lines = rows.flatMap((r) => r.months.map((m, i) => ({ category_id: r.category_id, department_id: r.department_id, month: months[i], amount_cents: cents(m) })).filter((l) => l.amount_cents > 0));
    const keys = new Set<string>();
    for (const r of rows) { const k = `${r.category_id}|${r.department_id ?? ''}`; if (keys.has(k)) return toast('Deux lignes ont la même catégorie et le même département.', 'bad'); keys.add(k); }
    setBusy(true);
    try { await api.put(`/budget-versions/${versionId}/lines`, { lines }); toast('Budget enregistré.'); setDirty(false); v.reload(); onChanged(); } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); }
  };
  const act = async (path: string, title: string, message: string, reason?: 'required') => {
    const r = await confirm({ title, message, reason, confirmLabel: title });
    if (!r.ok) return;
    try { await api.post(`/budget-versions/${versionId}/${path}`, { reason: r.reason }); toast('Opération effectuée.'); v.reload(); onChanged(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  const spread = (r: Row) => {
    const s = window.prompt(`Montant annuel à répartir également sur ${months.length} mois (MAD) :`, centsToInput(totalOf(r)));
    if (s == null) return; const c = parseMad(s); if (c == null || Number.isNaN(c)) return toast('Montant invalide', 'bad');
    const base = Math.floor(c / months.length); const rest = c - base * months.length;
    update(r.key, (x) => ({ ...x, months: months.map((_, i) => centsToInput(base + (i === months.length - 1 ? rest : 0))) }));
  };

  const section = (kind: 'recette' | 'depense', title: string) => (
    <Fragment key={kind}>
      <tr className="bg-stone-100"><td colSpan={months.length + 3} className="sticky left-0 px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-ink-600">{title}</td></tr>
      {rows.filter((r) => cat(r.category_id)?.kind === kind).map((r) => (
        <tr key={r.key} className="border-b border-stone-100">
          <td className="sticky left-0 z-10 min-w-[220px] bg-white px-2 py-1">
            <div className="text-xs font-medium">{cat(r.category_id)?.name}</div>
            {editable ? <Select className="mt-0.5 h-7 py-0 text-[11px]" value={r.department_id ?? ''} onChange={(x) => update(r.key, (y) => ({ ...y, department_id: x ? Number(x) : null }))} options={opts(deps)} placeholder="Sans département" />
              : <div className="text-[11px] text-ink-500">{deps.find((d) => d.id === r.department_id)?.name ?? 'Sans département'}</div>}
          </td>
          {r.months.map((m, i) => (
            <td key={i} className="px-0.5 py-1">
              {editable ? <input aria-label={`${cat(r.category_id)?.name} ${monthLabel(months[i])}`} inputMode="decimal" className={cx(inputCls, 'h-7 w-[92px] px-1.5 text-right text-xs tabular-nums', m && Number.isNaN(parseMad(m)) && 'border-red-400')} value={m}
                onChange={(e) => update(r.key, (x) => ({ ...x, months: x.months.map((y, j) => (j === i ? e.target.value : y)) }))} />
                : <div className="w-[92px] px-1.5 text-right text-xs tabular-nums">{m ? num(cents(m) / 100, 2) : '—'}</div>}
            </td>
          ))}
          <td className="px-2 text-right text-xs font-medium tabular-nums">{mad(totalOf(r))}</td>
          <td className="px-1">{editable && <div className="flex gap-1">
            <button className="rounded px-1.5 py-0.5 text-[11px] text-brand-700 hover:bg-brand-50" onClick={() => spread(r)} title="Répartir un montant annuel">Répartir</button>
            <button className="rounded px-1.5 py-0.5 text-[11px] text-ink-500 hover:bg-stone-100" title="Ajouter une ligne pour un autre département" onClick={() => { setRows((rs) => { const i = rs.findIndex((x) => x.key === r.key); const n = { ...r, key: `${r.category_id}|new${Date.now()}`, department_id: null, months: months.map(() => '') }; return [...rs.slice(0, i + 1), n, ...rs.slice(i + 1)]; }); setDirty(true); }}>+ Dépt</button>
          </div>}</td>
        </tr>
      ))}
      <tr className="bg-brand-50/60 font-semibold"><td className="sticky left-0 bg-brand-50 px-2 py-1.5 text-xs">Total {title.toLowerCase()}</td>
        {months.map((_, i) => <td key={i} className="px-1.5 text-right text-xs tabular-nums">{mad(monthKind(kind, i), { compact: true })}</td>)}<td className="px-2 text-right text-xs tabular-nums">{mad(sumKind(kind))}</td><td /></tr>
    </Fragment>
  );

  return (
    <Card className="min-w-0" title={<>{v.data.budget_name} · version {v.data.version_no} <Badge status={v.data.status} /></>}
      actions={<>
        {editable && <Button variant="primary" size="sm" onClick={save} disabled={busy || !dirty}>{busy ? 'Enregistrement…' : dirty ? 'Enregistrer' : 'Enregistré'}</Button>}
        {editable && v.data.status === 'brouillon' && <Button size="sm" disabled={dirty} onClick={() => act('submit', 'Soumettre', "La version sera figée et transmise pour approbation au comité directeur.")}>Soumettre</Button>}
        {can('budget.approve') && v.data.status === 'soumis' && <><Button size="sm" variant="primary" onClick={() => act('approve', 'Approuver', 'Cette version deviendra le budget de référence pour les calculs (KPI, écarts, alertes). Elle ne pourra plus être modifiée.')}>Approuver</Button>
          <Button size="sm" variant="danger" onClick={() => act('reject', 'Rejeter', 'La version repassera en modification.', 'required')}>Rejeter</Button></>}
      </>}>
      <div className="mb-3 grid grid-cols-2 gap-2 text-xs text-ink-600 sm:grid-cols-4">
        <div>Motif : <b>{v.data.reason ?? '—'}</b></div>
        <div>Recettes : <b className="tabular-nums">{mad(sumKind('recette'))}</b></div>
        <div>Dépenses : <b className="tabular-nums">{mad(sumKind('depense'))}</b></div>
        <div>Solde prévisionnel : <b className={cx('tabular-nums', sumKind('recette') - sumKind('depense') < 0 && 'text-red-700')}>{mad(sumKind('recette') - sumKind('depense'))}</b></div>
        {v.data.approved_at && <div className="col-span-2">Approuvé le {dfr(v.data.approved_at.slice(0, 10))}</div>}
      </div>
      {!editable && <p className="mb-2 text-xs text-ink-500">{v.data.status === 'approuve' ? 'Version approuvée : figée. Utilisez « Réviser » pour créer une nouvelle version avec motif.' : 'Lecture seule.'}</p>}
      <div className="overflow-x-auto rounded border border-stone-200">
        <table className="text-sm">
          <thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="sticky left-0 bg-stone-50 px-2 py-1.5 text-left">Catégorie / département</th>{months.map((m) => <th key={m} className="px-1.5 py-1.5 text-right">{monthShort(m)} {m.slice(2, 4)}</th>)}<th className="px-2 text-right">Total</th><th /></tr></thead>
          <tbody>{section('recette', 'Recettes')}{section('depense', 'Dépenses')}</tbody>
        </table>
      </div>
    </Card>
  );
}

function Comparison() {
  const { seasonId, month } = useApp();
  const deps = useRef_('/departments');
  const [dep, setDep] = useState('');
  const [mode, setMode] = useState<'mensuel' | 'cumul'>('cumul');
  const d = useLoad(() => api.get('/budget-comparison' + qs({ season_id: seasonId, month, department_id: dep })), [seasonId, month, dep]);
  const rows = useMemo(() => (d.data?.[mode] ?? []).filter((r: any) => r.budget != null || r.realise || r.engage), [d.data, mode]);
  const tot = (k: string, f: string) => rows.filter((r: any) => r.kind === k).reduce((s: number, r: any) => s + (r[f] ?? 0), 0);
  return (
    <Card title={`Comparaison budget / réalisé — ${mode === 'mensuel' ? monthLabel(month) : 'cumul de la saison à fin ' + monthLabel(month)}`}
      actions={<><Select className="h-8 w-36 py-1" value={mode} onChange={(x) => setMode(x as any)} options={[{ value: 'mensuel', label: 'Mensuel' }, { value: 'cumul', label: 'Cumul saison' }]} />
        <Select className="h-8 w-48 py-1" value={dep} onChange={setDep} options={opts(deps)} placeholder="Tous départements" /></>}>
      <p className="mb-3 text-xs text-ink-500">Réalisé = montants encaissés (recettes) et comptabilisés (dépenses). Écart = réalisé − budget. Seule la dernière version approuvée est retenue.</p>
      {d.loading ? <Spinner /> : d.error ? <ErrorBox error={d.error} /> : (
        <div className="overflow-x-auto"><table className="min-w-full text-sm">
          <thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-2 py-2 text-left">Catégorie</th><th className="px-2 text-right">Budget</th><th className="px-2 text-right">Engagé</th><th className="px-2 text-right">Constaté / Comptabilisé</th><th className="px-2 text-right">Réalisé</th><th className="px-2 text-right">Écart</th><th className="px-2 text-right">Taux</th></tr></thead>
          <tbody className="divide-y divide-stone-100">
            {(['recette', 'depense'] as const).map((k) => (
              <Fragment key={k}>
                <tr className="bg-stone-100 text-xs font-semibold uppercase text-ink-600"><td colSpan={7} className="px-2 py-1">{k === 'recette' ? 'Recettes' : 'Dépenses'}</td></tr>
                {rows.filter((r: any) => r.kind === k).map((r: any) => {
                  const unfav = r.ecart != null && (k === 'depense' ? r.ecart > 0 : r.ecart < 0);
                  return (
                    <tr key={r.id}><td className="px-2 py-1.5">{r.name}</td><td className="px-2 text-right tabular-nums">{r.budget == null ? <span className="text-ink-400">Non budgété</span> : mad(r.budget)}</td>
                      <td className="px-2 text-right tabular-nums text-ink-500">{k === 'depense' ? mad(r.engage) : '—'}</td>
                      <td className="px-2 text-right tabular-nums text-ink-500">{k === 'depense' ? mad(r.comptabilise) : mad(r.constate)}</td>
                      <td className="px-2 text-right font-medium tabular-nums">{mad(r.realise)}</td>
                      <td className={cx('px-2 text-right tabular-nums', unfav ? 'text-red-700' : 'text-emerald-700')}>{r.ecart == null ? '—' : mad(r.ecart)}</td>
                      <td className="px-2 text-right tabular-nums">{pct(r.taux)}</td></tr>
                  );
                })}
                <tr key={k + 't'} className="font-semibold"><td className="px-2 py-1.5">Total</td><td className="px-2 text-right tabular-nums">{mad(tot(k, 'budget'))}</td><td className="px-2 text-right tabular-nums">{k === 'depense' ? mad(tot(k, 'engage')) : '—'}</td>
                  <td className="px-2 text-right tabular-nums">{mad(tot(k, k === 'depense' ? 'comptabilise' : 'constate'))}</td><td className="px-2 text-right tabular-nums">{mad(tot(k, 'realise'))}</td><td className="px-2 text-right tabular-nums">{mad(tot(k, 'realise') - tot(k, 'budget'))}</td>
                  <td className="px-2 text-right tabular-nums">{tot(k, 'budget') ? pct(Math.round((tot(k, 'realise') / tot(k, 'budget')) * 10000) / 100) : '—'}</td></tr>
              </Fragment>
            ))}
          </tbody>
        </table></div>
      )}
    </Card>
  );
}
