// Commande fournisseur présentée comme un bon de commande : une ligne par modèle, les tailles en colonnes.
import { useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { Badge, Button, Field, Modal, Select, cx, inputCls } from '../../components/ui';
import { centsToInput, dfr, mad } from '../../lib/format';
import { Destination, Money, Muted, Notice, VariantPicker, cents, int, useAct, useStore, validMoney } from './shared';

const NONE = 'Sans taille';
export interface GridRow { key: string; product_id: number; label: string; sku: string; destination: string; variants: { variant_id: number; size: string; sort: number }[]; qty: Record<number, string>; cost: string; free: boolean; expected: string }
const groupKey = (v: any) => `${v.product_id}|${v.color}|${v.model}`;
const rowLabel = (v: any) => [v.name, [v.color, v.model].filter(Boolean).join(' · ')].filter(Boolean).join(' – ');
const variantsOf = (items: any[], k: string) => items.filter((v) => groupKey(v) === k).map((v) => ({ variant_id: v.variant_id, size: v.size ?? NONE, sort: v.size_sort ?? -1 })).sort((a, b) => a.sort - b.sort || a.size.localeCompare(b.size, 'fr'));
/** Modèles proposés à la recherche : un seul choix par produit et couleur, toutes tailles comprises. */
export const models = (items: any[]) => [...new Map(items.map((v) => [groupKey(v), { ...v, label: rowLabel(v), barcode: null }])).values()];
export function newRow(items: any[], v: any, vat: number, qty: Record<number, string> = {}): GridRow {
  // prix d'achat de la fiche : TTC ; il est proposé hors taxes si la commande porte une TVA
  const ttc = v.purchase_price_cents ?? v.last_cost_cents; return { key: `${groupKey(v)}|${Math.random()}`, product_id: v.product_id, label: rowLabel(v), sku: v.sku, destination: v.destination, variants: variantsOf(items, groupKey(v)), qty, cost: ttc ? centsToInput(Math.round(ttc / (1 + vat / 100))) : '', free: false, expected: '' };
}
export function rowsOf(items: any[], lines: any[]): GridRow[] {
  const map = new Map<string, GridRow>();
  for (const l of lines) {
    const k = `${groupKey(l)}|${l.unit_cost_cents}|${l.own_expected_date ?? ''}`; const known = variantsOf(items, groupKey(l)); const mine = { variant_id: l.variant_id, size: l.size ?? NONE, sort: l.size_sort ?? -1 };
    const r = map.get(k) ?? { key: k, product_id: l.product_id, label: rowLabel(l), sku: l.sku, destination: l.destination, variants: known, qty: {}, cost: l.unit_cost_cents ? centsToInput(l.unit_cost_cents) : '', free: !l.unit_cost_cents, expected: l.own_expected_date ?? '' };
    if (!r.variants.some((v) => v.variant_id === l.variant_id)) r.variants = [...r.variants, mine].sort((a, b) => a.sort - b.sort); r.qty[l.variant_id] = String(l.qty); map.set(k, r);
  }
  return [...map.values()];
}
export const rowQty = (r: GridRow) => r.variants.reduce((a, v) => a + (Number(r.qty[v.variant_id]) || 0), 0);
const price = (r: GridRow) => (r.free ? 0 : cents(r.cost));
export const gridLines = (rows: GridRow[]) => rows.flatMap((r) => r.variants.filter((v) => Number(r.qty[v.variant_id]) > 0).map((v) => ({ variant_id: v.variant_id, qty: Number(r.qty[v.variant_id]), unit_cost_cents: price(r), expected_date: r.expected || null })));
export const gridErrors = (rows: GridRow[]) => [!rows.length && 'Ajoutez au moins un produit.', ...rows.filter((r) => !rowQty(r)).map((r) => `Indiquez les quantités par taille de « ${r.label} ».`), !validMoney(...rows.map((r) => r.cost)) && 'Un prix est invalide (exemple : 125,50).', ...rows.filter((r) => !r.free && !cents(r.cost)).map((r) => `Indiquez le prix de « ${r.label} », ou cochez « Offert ».`)].filter(Boolean) as string[];
/** Mêmes règles que le serveur : frais et prix hors taxes, TVA calculée sur le total. */
export function gridTotals(rows: GridRow[], fees: number, vat: number) { const goods = rows.reduce((a, r) => a + rowQty(r) * price(r), 0); const ht = goods + fees; const tax = Math.round((ht * vat) / 100); return { goods, ht, tax, ttc: ht + tax, units: rows.reduce((a, r) => a + rowQty(r), 0) }; }

const th = 'px-2 py-2 text-[11px] font-semibold uppercase tracking-wide text-ink-500'; const td = 'px-2 py-1.5 align-middle';
function columns(list: { size: string; sort: number }[]) { return [...new Map([...list].sort((a, b) => a.sort - b.sort || a.size.localeCompare(b.size, 'fr')).map((v) => [v.size, v.size])).values()]; }
const ORDER = ['store', 'equipe', 'ecole'];
const byDest = <T extends { destination: string }>(rows: T[]) => ORDER.map((d) => ({ d, rows: rows.filter((r) => r.destination === d) })).filter((g) => g.rows.length);

export function EditGrid({ items, rows, onChange, vat }: { items: any[]; rows: GridRow[]; onChange: (r: GridRow[]) => void; vat: number }) {
  const set = (key: string, p: Partial<GridRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...p } : r))); const list = useMemo(() => models(items), [items]); const tag = vat ? ' HT' : '';
  return <div className="space-y-3">
    <VariantPicker items={list} placeholder="Ajouter un modèle : nom, référence ou couleur" info={(v) => <Destination value={v.destination} />} onPick={(v) => onChange([...rows, newRow(items, v, vat)])} />
    {byDest(rows).map((g) => { const cols = columns(g.rows.flatMap((r) => r.variants)); return <div key={g.d}><div className="mb-1"><Destination value={g.d} /></div><div className="overflow-x-auto rounded-md border border-stone-200"><table className="min-w-full bg-white text-sm">
      <thead className="bg-stone-50 text-left"><tr><th className={cx(th, 'min-w-[150px]')}>Modèle</th>{cols.map((c) => <th key={c} className={cx(th, 'whitespace-nowrap text-center')}>{c}</th>)}<th className={cx(th, 'text-right')}>Qté</th><th className={th}>Prix{tag}</th><th className={cx(th, 'text-right')}>Total{tag}</th><th className={th}>Délai</th><th className={th} /></tr></thead>
      <tbody className="divide-y divide-stone-100">{g.rows.map((r) => <tr key={r.key}><td className={td}>{r.label} <Muted className="block">{r.sku}</Muted></td>
        {cols.map((c) => { const v = r.variants.find((x) => x.size === c); return <td key={c} className="px-1 py-1.5">{v ? <input inputMode="numeric" aria-label={`${r.label}, ${c}`} className={cx(inputCls, '!w-14 !px-1 text-center tabular-nums')} value={r.qty[v.variant_id] ?? ''} onChange={(e) => set(r.key, { qty: { ...r.qty, [v.variant_id]: e.target.value.replace(/\D/g, '') } })} onFocus={(e) => e.target.select()} /> : null}</td>; })}
        <td className={cx(td, 'text-right font-medium tabular-nums')}>{int(rowQty(r))}</td>
        <td className={td}><Money className="!w-24" label={`Prix, ${r.label}`} value={r.free ? '' : r.cost} disabled={r.free} onChange={(v) => set(r.key, { cost: v })} /><label className="mt-1 flex items-center gap-1 text-xs text-ink-600"><input type="checkbox" checked={r.free} onChange={(e) => set(r.key, { free: e.target.checked })} />Offert</label></td>
        <td className={cx(td, 'whitespace-nowrap text-right tabular-nums')}>{mad(rowQty(r) * price(r))}</td><td className={td}><input type="date" aria-label={`Délai, ${r.label}`} className={cx(inputCls, '!w-36')} value={r.expected} onChange={(e) => set(r.key, { expected: e.target.value })} /></td>
        <td className={td}><button type="button" aria-label={`Retirer ${r.label}`} className="text-ink-500 hover:text-red-700" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>✕</button></td></tr>)}</tbody></table></div></div>; })}
  </div>;
}

/** Lecture : tailles, livré, reste et situation de chaque modèle, par destination. */
export function ViewGrid({ o, today }: { o: any; today: string }) {
  const money = o.total_cents != null; const tag = o.vat_rate ? ' HT' : ''; const map = new Map<string, any>(); const placed = ['commandee', 'partielle', 'receptionnee'].includes(o.status);
  for (const l of o.lines) { const k = `${groupKey(l)}|${l.unit_cost_cents}|${l.expected_date}`; const r = map.get(k) ?? { key: k, label: rowLabel(l), sku: l.sku, destination: l.destination, unit: l.unit_cost_cents, expected: l.expected_date, sizes: [], qty: 0, received: 0, pending: 0 }; r.sizes.push({ size: l.size ?? NONE, sort: l.size_sort ?? -1, qty: l.qty }); r.qty += l.qty; r.received += l.received; r.pending += l.pending; map.set(k, r); }
  const state = (r: any) => (r.received >= r.qty ? <Badge tone="good">Livré</Badge> : r.pending ? <Badge tone="info">À contrôler</Badge> : o.closed_reason || o.status === 'annulee' ? <Badge>Non livré</Badge> : !placed ? <Badge>Non commandé</Badge> : r.expected && r.expected < today ? <Badge tone="bad">En retard</Badge> : r.received ? <Badge tone="warn">Partiel</Badge> : <Badge tone="info">À livrer</Badge>);
  return <div className="space-y-3">{byDest([...map.values()]).map((g) => { const cols = columns(g.rows.flatMap((r) => r.sizes)); const sum = (k: string) => g.rows.reduce((a, r) => a + r[k], 0); return <div key={g.d}><div className="mb-1"><Destination value={g.d} /></div><div className="overflow-x-auto rounded-md border border-stone-200"><table className="min-w-full bg-white text-sm">
    <thead className="bg-stone-50 text-left"><tr><th className={th}>Modèle</th>{cols.map((c) => <th key={c} className={cx(th, 'whitespace-nowrap text-center')}>{c}</th>)}<th className={cx(th, 'text-right')}>Qté</th>{money && <><th className={cx(th, 'text-right')}>Prix{tag}</th><th className={cx(th, 'text-right')}>Total{tag}</th></>}<th className={th}>Délai</th><th className={cx(th, 'text-right')}>Livré</th><th className={cx(th, 'text-right')}>Reste</th><th className={th}>Situation</th></tr></thead>
    <tbody className="divide-y divide-stone-100">{g.rows.map((r) => <tr key={r.key}><td className={td}>{r.label} <Muted className="block">{r.sku}</Muted></td>{cols.map((c) => <td key={c} className={cx(td, 'text-center tabular-nums')}>{r.sizes.filter((s: any) => s.size === c).reduce((a: number, s: any) => a + s.qty, 0) || ''}</td>)}<td className={cx(td, 'text-right font-medium tabular-nums')}>{int(r.qty)}</td>
      {money && <><td className={cx(td, 'whitespace-nowrap text-right tabular-nums')}>{r.unit ? mad(r.unit) : <Badge tone="good">Offert</Badge>}</td><td className={cx(td, 'whitespace-nowrap text-right tabular-nums')}>{mad(r.unit * r.qty)}</td></>}<td className={cx(td, 'whitespace-nowrap')}>{dfr(r.expected)}</td><td className={cx(td, 'text-right tabular-nums')}>{int(r.received)}</td><td className={cx(td, 'text-right tabular-nums')}>{int(Math.max(0, r.qty - r.received))}</td><td className={td}>{state(r)}</td></tr>)}</tbody>
    {g.rows.length > 1 && <tfoot className="border-t border-stone-300 bg-stone-50 font-semibold"><tr><td className={td}>Total</td>{cols.map((c) => <td key={c} />)}<td className={cx(td, 'text-right tabular-nums')}>{int(sum('qty'))}</td>{money && <><td /><td className={cx(td, 'whitespace-nowrap text-right tabular-nums')}>{mad(g.rows.reduce((a, r) => a + r.unit * r.qty, 0))}</td></>}<td /><td className={cx(td, 'text-right tabular-nums')}>{int(sum('received'))}</td><td className={cx(td, 'text-right tabular-nums')}>{int(Math.max(0, sum('qty') - sum('received')))}</td><td /></tr></tfoot>}</table></div></div>; })}</div>;
}

// ------------------------------------------------------------ Répartition des tailles après la commande
export function SizeSplit({ o, items, onClose, onDone }: { o: any; items: any[]; onClose: () => void; onDone: () => void }) {
  const { act, busy } = useAct(); const [err, setErr] = useState(''); const got = useMemo(() => new Map<number, number>(o.lines.map((l: any) => [l.variant_id, l.received + l.pending])), [o]);
  const [rows, setRows] = useState<GridRow[]>(() => { const m = new Map<string, GridRow>(); for (const r of rowsOf(items, o.lines)) { const k = `${r.label}|${r.sku}`; const x = m.get(k); if (x) Object.assign(x.qty, r.qty); else m.set(k, r); } return [...m.values()].filter((r) => r.variants.length > 1); }); const [target] = useState(() => new Map(rows.map((r) => [r.key, rowQty(r)])));
  const cols = columns(rows.flatMap((r) => r.variants)); const bad = rows.filter((r) => rowQty(r) !== target.get(r.key));
  const save = () => { setErr(''); act(() => api.post(`/store/purchase-orders/${o.id}/sizes`, { lines: rows.flatMap((r) => r.variants.map((v) => ({ variant_id: v.variant_id, qty: Number(r.qty[v.variant_id]) || 0 }))) }), 'Tailles enregistrées', setErr).then((r) => { if (r) { onDone(); onClose(); } }); };
  return <Modal open wide="xl" onClose={onClose} title={`Répartir les tailles de ${o.number}`} footer={<><Button onClick={onClose}>Fermer</Button><Button variant="primary" disabled={busy || !rows.length || !!bad.length} onClick={save}>Enregistrer les tailles</Button></>}><div className="space-y-3"><Notice>Le nombre de pièces par modèle et le montant de la commande ne changent pas.</Notice>
    {!rows.length ? <p className="text-sm">Aucun modèle de cette commande n’existe en plusieurs tailles. Ajoutez les tailles dans sa fiche du catalogue.</p> : <div className="overflow-x-auto rounded-md border border-stone-200"><table className="min-w-full bg-white text-sm"><thead className="bg-stone-50 text-left"><tr><th className={th}>Modèle</th>{cols.map((c) => <th key={c} className={cx(th, 'whitespace-nowrap text-center')}>{c}</th>)}<th className={cx(th, 'text-right')}>Réparti</th></tr></thead>
      <tbody className="divide-y divide-stone-100">{rows.map((r) => <tr key={r.key}><td className={td}>{r.label}</td>{cols.map((c) => { const v = r.variants.find((x) => x.size === c); return <td key={c} className="px-1 py-1.5">{v && <input inputMode="numeric" aria-label={`${r.label}, ${c}`} title={got.get(v.variant_id) ? `${got.get(v.variant_id)} déjà reçu(s)` : undefined} className={cx(inputCls, '!w-14 !px-1 text-center tabular-nums')} value={r.qty[v.variant_id] ?? ''} onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, qty: { ...x.qty, [v.variant_id]: e.target.value.replace(/\D/g, '') } } : x)))} onFocus={(e) => e.target.select()} />}</td>; })}<td className={cx(td, 'whitespace-nowrap text-right font-medium tabular-nums', rowQty(r) !== target.get(r.key) && 'text-red-700')}>{int(rowQty(r))} / {int(target.get(r.key))}</td></tr>)}</tbody></table></div>}{err && <Notice tone="bad">{err}</Notice>}</div></Modal>;
}

// ------------------------------------------------------------ Échéancier de paiement
export interface TermRow { label: string; percent: string; due_on: string; due_date: string }
export const termsIn = (t: any[] | undefined): TermRow[] => (t ?? []).map((x) => ({ label: x.label, percent: String(x.percent).replace('.', ','), due_on: x.due_on, due_date: x.due_on === 'date' ? x.due_date ?? '' : '' }));
const pc = (s: string) => Number(s.replace(',', '.')) || 0;
export const termsOut = (t: TermRow[]) => t.map((x) => ({ label: x.label.trim(), percent: pc(x.percent), due_on: x.due_on, due_date: x.due_on === 'date' ? x.due_date : null }));
export const termErrors = (t: TermRow[]) => (!t.length ? [] : [Math.round(t.reduce((a, x) => a + pc(x.percent) * 100, 0)) !== 10000 && 'L’échéancier doit totaliser 100 %.', t.some((x) => x.label.trim().length < 2 || pc(x.percent) <= 0) && 'Complétez chaque échéance (libellé et pourcentage).', t.some((x) => x.due_on === 'date' && !x.due_date) && 'Indiquez la date de chaque échéance à date fixe.'].filter(Boolean) as string[]);
const HALF: TermRow[] = [{ label: '50 % à la commande', percent: '50', due_on: 'commande', due_date: '' }, { label: '50 % à la livraison', percent: '50', due_on: 'livraison', due_date: '' }];
export function TermsEditor({ rows, onChange, total }: { rows: TermRow[]; onChange: (t: TermRow[]) => void; total: number }) {
  const { meta } = useStore(); const set = (i: number, p: Partial<TermRow>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...p } : r))); const left = Math.max(0, 100 - rows.reduce((a, r) => a + pc(r.percent), 0));
  return <fieldset className="rounded-md border border-stone-200 p-3"><legend className="px-1 text-sm font-semibold">Échéancier de paiement</legend><div className="space-y-2">{!rows.length && <Muted className="block">Facultatif. Sans échéancier, la date limite est celle de la facture.</Muted>}
    {rows.map((r, i) => <div key={i} className="flex flex-wrap items-end gap-2"><Field label="Versement" className="min-w-[180px] flex-1"><input className={inputCls} value={r.label} onChange={(e) => set(i, { label: e.target.value })} /></Field><Field label="Part (%)" className="w-20"><input inputMode="decimal" aria-label={`Part du versement ${i + 1}`} className={cx(inputCls, 'text-right')} value={r.percent} onChange={(e) => set(i, { percent: e.target.value })} /></Field><Field label="Exigible" className="w-44"><Select value={r.due_on} onChange={(v) => set(i, { due_on: v })} options={Object.entries(meta.labels.term_triggers).map(([value, l]) => ({ value, label: l as string }))} /></Field>{r.due_on === 'date' && <Field label="Date"><input type="date" className={inputCls} value={r.due_date} onChange={(e) => set(i, { due_date: e.target.value })} /></Field>}<span className="pb-2 text-sm tabular-nums">{mad(Math.round((total * pc(r.percent)) / 100))}</span><button type="button" aria-label={`Retirer le versement ${i + 1}`} className="pb-2 text-ink-500 hover:text-red-700" onClick={() => onChange(rows.filter((_, k) => k !== i))}>✕</button></div>)}
    <div className="flex gap-2">{!rows.length && <Button size="sm" type="button" onClick={() => onChange(HALF)}>50 % à la commande, 50 % à la livraison</Button>}<Button size="sm" type="button" onClick={() => onChange([...rows, { label: `Versement ${rows.length + 1}`, percent: left ? String(left) : '', due_on: 'date', due_date: '' }])}>Ajouter un versement</Button></div></div></fieldset>;
}
