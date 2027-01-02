// 6. Ventes : caisse, journal des ventes et avoirs.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { useApp, useLoad } from '../../lib/hooks';
import { Button, Card, Empty, ErrorBox, Field, Modal, Select, Spinner, Tabs, cx, inputCls, useConfirm } from '../../components/ui';
import { DataTable } from '../../components/DataTable';
import { dfr, dtfr, mad, pct } from '../../lib/format';
import { CustomerPicker, DocLink, Facts, FilterBar, Line, Lines, Money, Muted, Notice, Pager, Payments, Photo, SearchBox, State, Table, Warn, addLine, catOptions, filterQs, int, lineErrors, matches, newKey, payErrors, payTotal, plural, toLines, toPayments, totalsOf, useAct, useDebounced, useFilters, usePaged, usePayments, useStore } from './shared';

export default function Sales() {
  const { can } = useApp(); const [sp, setSp] = useSearchParams(); const tabs = [...(can('store.sell') ? [{ value: 'caisse', label: 'Nouvelle vente' }] : []), { value: 'journal', label: 'Journal des ventes' }, { value: 'avoirs', label: 'Avoirs' }].filter((t) => t.value !== 'avoirs' || ['store.sell', 'store.manage', 'store.finance.read'].some(can));
  const tab = tabs.find((t) => t.value === sp.get('vue'))?.value ?? tabs[0].value;
  return <><Tabs tabs={tabs} value={tab} onChange={(v) => setSp({ vue: v })} />{tab === 'caisse' ? <Till /> : tab === 'journal' ? <Journal /> : <Credits />}</>;
}

// ------------------------------------------------------------ Caisse
function Till() {
  const { meta } = useStore(); const { can } = useApp(); const manager = can('store.manage'); const { act, busy } = useAct();
  const list = useLoad<any[]>(() => api.get('/store/sellable'), []); const [q, setQ] = useState(''); const [cat, setCat] = useState(''); const [open, setOpen] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>([]); const [discount, setDiscount] = useState(''); const [why, setWhy] = useState(''); const [customer, setCustomer] = useState<any>(null); const [due, setDue] = useState(''); const [date, setDate] = useState(meta.today); const [notes, setNotes] = useState(''); const [key, setKey] = useState(newKey); const [err, setErr] = useState(''); const [done, setDone] = useState<any>(null);
  const t = totalsOf(lines, discount); const pays = usePayments(t.net); const rest = t.net - payTotal(pays.rows);
  const products = useMemo(() => { const m = new Map<number, any>(); for (const v of list.data ?? []) { const p = m.get(v.product_id) ?? { id: v.product_id, name: v.name, sku: v.sku, photo_id: v.photo_id, category_id: v.category_id, category: v.category, variants: [], available: 0, text: '' }; p.variants.push(v); p.available += v.available; p.text += ` ${v.barcode ?? ''} ${v.product_barcode ?? ''} ${v.variant_label}`; m.set(v.product_id, p); } return [...m.values()]; }, [list.data]);
  const cats = catOptions(meta, true).filter((c) => products.some((p) => p.category_id === c.value)); const shown = products.filter((p) => (!cat || String(p.category_id) === cat) && matches(q, p.name, p.sku, p.text));
  const add = (v: any) => { setLines((l) => addLine(l, v)); setErr(''); };
  const scan = () => { const s = q.trim(); if (!s) return; const hit = (list.data ?? []).filter((v) => v.barcode === s); if (hit.length === 1) { add(hit[0]); setQ(''); return; } if (shown.length === 1) { if (shown[0].variants.length === 1) { add(shown[0].variants[0]); setQ(''); } else setOpen(shown[0].id); } };
  const discounted = t.discount > 0; const errors = lines.length ? [...lineErrors(lines, discount), ...payErrors(pays.rows, t.net), ...(rest > 0 && !customer ? ['Une vente non soldée exige un client identifié.'] : []), ...(rest > 0 && customer && !due ? ['Indiquez la date à laquelle le reste sera payé.'] : [])] : [];
  const clear = () => { setLines([]); setDiscount(''); setWhy(''); setCustomer(null); setDue(''); setNotes(''); setDate(meta.today); pays.reset(); setKey(newKey()); setErr(''); };
  const save = async () => {
    setErr(''); const r = await act((x) => api.post('/store/sales', { sale_date: date !== meta.today ? date : null, customer_id: customer?.id ?? null, lines: toLines(lines), discount_cents: totalsOf([], discount).discount || null, discount_reason: why || null, payments: toPayments(pays.rows), due_date: rest > 0 ? due : null, notes: notes || null, force_note: x.force_note, client_ref: key }), (s: any) => `Vente ${s.number} enregistrée`, setErr);
    if (r) { setDone(r); clear(); list.reload(); } else list.reload();
  };
  if (list.error) return <ErrorBox error={list.error} onRetry={list.reload} />; if (!list.data) return <Spinner />;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap gap-2"><input type="search" autoFocus className={cx(inputCls, 'min-w-0 flex-1')} aria-label="Chercher un produit ou scanner un code-barres" placeholder="Chercher un produit ou scanner un code-barres" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), scan())} />
          <Select className="!w-[calc(50%-4px)] sm:!w-52" aria-label="Catégorie" value={cat} onChange={setCat} placeholder="Toutes les catégories" options={cats} /></div>
        {!products.length ? <Empty>Aucun produit en vente. Créez d’abord les produits dans le catalogue.</Empty> : !shown.length ? <Empty>Aucun produit ne correspond à cette recherche.</Empty> : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">{shown.map((p) => { const one = p.variants.length === 1; const prices = [...new Set<number>(p.variants.map((v: any) => v.price_cents))]; return (
            <div key={p.id} className={cx('rounded-lg border bg-white', open === p.id ? 'border-brand-500' : 'border-stone-200')}>
              <button type="button" className="flex w-full items-center gap-2.5 p-2.5 text-left hover:bg-stone-50" aria-expanded={one ? undefined : open === p.id} onClick={() => (one ? add(p.variants[0]) : setOpen(open === p.id ? null : p.id))}>
                <Photo productId={p.id} photoId={p.photo_id} name={p.name} className="h-12 w-12" />
                <span className="min-w-0"><span className="block text-sm font-medium leading-snug text-ink-900">{p.name}</span><span className="block text-sm tabular-nums">{prices.length > 1 ? `dès ${mad(Math.min(...prices))}` : mad(prices[0])}</span><span className={cx('block text-xs', p.available > 0 ? 'text-ink-500' : 'font-medium text-red-700')}>{p.available > 0 ? `${int(p.available)} en stock` : 'Épuisé'}</span></span>
              </button>
              {!one && open === p.id && <div className="flex flex-wrap gap-1.5 border-t border-stone-100 p-2.5">{p.variants.map((v: any) => <button key={v.variant_id} type="button" onClick={() => add(v)} className={cx('rounded-md border px-2 py-1 text-xs font-medium', v.available > 0 ? 'border-stone-300 hover:border-brand-500 hover:bg-brand-50' : 'border-stone-200 text-ink-400')}>{v.variant_label} <span className="tabular-nums">({int(v.available)})</span></button>)}</div>}
            </div>); })}</div>)}
      </div>
      <Card title={lines.length ? `Vente en cours : ${plural(t.units, 'article')}` : 'Vente en cours'} actions={lines.length > 0 && <Button size="sm" variant="ghost" onClick={clear}>Vider</Button>} className="self-start xl:sticky xl:top-16">
        {!lines.length ? <p className="py-6 text-center text-sm text-ink-500">Touchez un produit pour l’ajouter.</p> : <div className="space-y-4">
          <Lines lines={lines} onChange={setLines} editPrice={manager} />
          <div className="space-y-2 border-t border-stone-200 pt-3 text-sm">
            <div className="flex justify-between"><span>Montant brut</span><span className="tabular-nums">{mad(t.gross)}</span></div>
            <div className="flex items-center justify-between gap-2"><span>Remise sur la vente</span><Money label="Remise sur la vente" className="!w-28" value={discount} onChange={setDiscount} /></div>
            {discounted && <input className={inputCls} aria-label="Motif de la remise" placeholder={`Motif de la remise${manager ? ' (obligatoire au-delà du plafond vendeur)' : ''}`} value={why} onChange={(e) => setWhy(e.target.value)} />}
            {discounted && !manager && t.gross > 0 && (t.discount / t.gross) * 100 > meta.settings.seller_max_discount_pct && <Notice tone="warn">Remise de {pct(Math.round((t.discount / t.gross) * 1000) / 10)} : au-delà de {pct(meta.settings.seller_max_discount_pct)}, le responsable du Store doit enregistrer la vente.</Notice>}
            <div className="flex items-baseline justify-between border-t border-stone-200 pt-2 text-base font-semibold"><span>À payer</span><span className="text-xl">{mad(t.net)}</span></div>
          </div>
          <CustomerPicker value={customer} onChange={setCustomer} />
          <Payments state={pays} due={t.net} customer={customer} />
          {rest > 0 && customer && <Field label="Reste à payer le"><input type="date" className={inputCls} min={meta.today} value={due} onChange={(e) => setDue(e.target.value)} /></Field>}
          {manager && <details className="text-sm"><summary className="cursor-pointer text-xs text-brand-700">Date de la vente et observation</summary><div className="mt-2 space-y-2"><Field label="Date de la vente"><input type="date" className={inputCls} max={meta.today} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field><Field label="Observation"><input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field></div></details>}
          <Warn errors={errors} />{err && <Notice tone="bad">{err}</Notice>}
          <Button variant="primary" className="h-11 w-full text-base" disabled={busy || errors.length > 0} onClick={save}>{busy ? 'Enregistrement…' : `Valider la vente · ${mad(t.net)}`}</Button>
        </div>}
      </Card>
      <Modal open={!!done} onClose={() => setDone(null)} title="Vente enregistrée" footer={<Button variant="primary" onClick={() => setDone(null)}>Nouvelle vente</Button>}>
        {done && <div className="space-y-4 text-sm"><p><b>{done.number}</b> : {mad(done.net_cents)}{done.rest_cents > 0 ? `, reste ${mad(done.rest_cents)} à payer` : ', entièrement réglée'}.</p>
          {done.payments.some((p: any) => p.tendered_cents > p.amount_cents) && <p className="text-base">Monnaie à rendre : <b>{mad(done.payments.reduce((a: number, p: any) => a + Math.max(0, (p.tendered_cents ?? p.amount_cents) - p.amount_cents), 0))}</b></p>}
          <div className="flex flex-wrap gap-2"><DocLink primary href={`/store/sales/${done.id}/receipt`}>Ticket de caisse (PDF)</DocLink><DocLink href={`/store/sales/${done.id}/receipt?format=a5`}>Reçu A5 (PDF)</DocLink></div></div>}
      </Modal>
    </div>
  );
}

// ------------------------------------------------------------ Journal des ventes
function Journal() {
  const { meta } = useStore(); const [f, setF] = useFilters({ period: 'year' }); const [sp, setSp] = useSearchParams(); const [q, setQ] = useState(sp.get('q') ?? ''); const [state, setState] = useState(''); const dq = useDebounced(q.trim()); const [open, setOpen] = useState<number | null>(Number(sp.get('vente')) || null);
  const range = useMemo(() => rangeOf(f, meta.today), [f, meta.today]); const d = usePaged('/store/sales', { q: dq, state, seller: f.seller, ...(dq ? {} : range) });
  return <>
    <FilterBar value={f} onChange={setF} show={['seller']}><SearchBox value={q} onChange={setQ} placeholder="N° de vente, client, téléphone" /><Select className="!w-[calc(50%-4px)] sm:!w-48" aria-label="Situation" value={state} onChange={setState} placeholder="Toutes les ventes" options={[{ value: 'payee', label: 'Payées' }, { value: 'partielle', label: 'Reste à payer' }, { value: 'retour', label: 'Avec retour' }, { value: 'annulee', label: 'Annulées' }]} /></FilterBar>
    {d.error ? <ErrorBox error={d.error} onRetry={d.reload} /> : !d.data ? <Spinner /> : <>
      <p className="mb-2 text-sm text-ink-600">{plural(d.data.total, 'vente')}, montant net {mad(d.data.net_cents)} (ventes annulées exclues, retours non déduits).</p>
      <DataTable searchable={false} pageSize={d.size} rows={d.data.rows} onRowClick={(r: any) => setOpen(r.id)} empty="Aucune vente pour ces critères." columns={[
        { key: 'number', label: 'Numéro', className: 'whitespace-nowrap' }, { key: 'sale_date', label: 'Date', render: (r) => dfr(r.sale_date) }, { key: 'items', label: 'Articles', className: 'min-w-[220px]' }, { key: 'customer', label: 'Client', hideOnMobile: true, render: (r) => r.customer ?? <Muted>Anonyme</Muted> }, { key: 'seller', label: 'Vendeur', hideOnMobile: true }, { key: 'methods', label: 'Règlement', hideOnMobile: true },
        { key: 'net_cents', label: 'Net', align: 'right', render: (r) => <span className={r.status === 'annulee' ? 'line-through' : ''}>{mad(r.net_cents)}</span> }, { key: 'state', label: 'Situation', render: (r) => <State kind="sale" value={r.state} /> }]} />
      <Pager total={d.data.total} page={d.page} size={d.size} onPage={d.setPage} /></>}
    {open && <SaleModal id={open} onClose={() => { setOpen(null); if (sp.has('vente')) { sp.delete('vente'); setSp(sp); } }} onChange={d.reload} />}
  </>;
}
export function rangeOf(f: any, today: string): { from: string; to: string } {
  if (f.period === 'custom') return { from: f.from, to: f.to }; if (f.period === 'today') return { from: today, to: today }; if (f.period === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  const d = new Date(`${today}T00:00:00Z`); const iso = (x: Date) => x.toISOString().slice(0, 10); if (f.period === 'month') return { from: `${today.slice(0, 8)}01`, to: iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))) };
  const a = new Date(d); a.setUTCDate(a.getUTCDate() - ((a.getUTCDay() + 6) % 7)); const b = new Date(a); b.setUTCDate(b.getUTCDate() + 6); return { from: iso(a), to: iso(b) };
}
export function SaleModal({ id, onClose, onChange }: { id: number; onClose: () => void; onChange?: () => void }) {
  const { can } = useApp(); const ask = useConfirm(); const { act, busy } = useAct(); const d = useLoad<any>(() => api.get(`/store/sales/${id}`), [id]); const [pay, setPay] = useState(false); const [fix, setFix] = useState<any>(null); const s = d.data;
  const refresh = () => { d.reload(); onChange?.(); };
  const cancel = async () => { const a = await ask({ title: `Annuler la vente ${s.number}`, danger: true, confirmLabel: 'Annuler la vente', reason: 'required', message: 'Les produits reviennent en stock, la recette et les règlements sont annulés. La vente reste visible dans l’historique.' }); if (a.ok && (await act((x) => api.post(`/store/sales/${id}/cancel`, { reason: a.reason, note: x.note }), 'Vente annulée'))) refresh(); };
  const live = s && s.status === 'validee';
  return <Modal open onClose={onClose} wide title={s ? `Vente ${s.number}` : 'Vente'} footer={s && <><DocLink href={`/store/sales/${id}/receipt`}>Ticket (PDF)</DocLink><DocLink href={`/store/sales/${id}/receipt?format=a5`}>Reçu A5</DocLink>
    {live && s.rest_cents > 0 && can('store.sell') && <Button variant="primary" onClick={() => setPay(true)}>Encaisser le reste</Button>}{live && can('store.manage') && s.returned_units < s.units && <Link className="inline-flex h-9 items-center rounded-md border border-stone-300 px-3.5 text-sm font-medium" to={`/store/retours?vente=${s.id}`}>Retour ou échange</Link>}{live && can('store.validate') && !s.returns.length && <Button variant="danger" disabled={busy} onClick={cancel}>Annuler la vente</Button>}</>}>
    {d.error ? <ErrorBox error={d.error} /> : !s ? <Spinner /> : <div className="space-y-4">
      <Facts cols={4} rows={[['Situation', <State key="s" kind="sale" value={s.state} />], ['Date', dfr(s.sale_date)], ['Enregistrée le', dtfr(s.sold_at)], ['Vendeur', s.seller], ['Client', s.customer ? `${s.customer} (${s.customer_code})` : 'Non identifié'], ['Recette comptabilisée', s.revenue_ref], ...(s.order_number ? [['Commande', s.order_number] as [any, any]] : []), ...(s.due_date && s.rest_cents > 0 ? [['Échéance', dfr(s.due_date)] as [any, any]] : []), ...(s.cancelled_at ? [['Annulée', `${s.cancelled_by_name ?? ''} : ${s.cancel_reason}`] as [any, any]] : []), ...(s.notes ? [['Observation', s.notes] as [any, any]] : [])]} />
      <Table head={[{ h: 'Article' }, { h: 'Qté', r: true }, { h: 'Prix', r: true }, { h: 'Remise', r: true, hide: true }, { h: 'Net', r: true }, { h: 'Retourné', r: true, hide: true }]} rows={s.lines.map((l: any) => [<span key="l">{l.label} <Muted>{l.sku}</Muted></span>, int(l.qty), mad(l.unit_price_cents), mad(l.discount_cents + l.share_discount_cents), mad(l.net_cents), int(l.returned)])} foot={['Total', int(s.units), '', mad(s.discount_cents), mad(s.net_cents), int(s.returned_units)]} />
      {s.discount_reason && <p className="text-sm text-ink-600">Motif de la remise : {s.discount_reason}</p>}
      {s.cogs_cents != null && can('store.finance.read') && <p className="text-sm text-ink-600">Coût des marchandises {mad(s.cogs_cents)}, marge brute <b className="text-ink-900">{mad(s.margin_cents)}</b>{s.on_sales_pct != null && ` (taux de marque ${pct(s.on_sales_pct)})`}.</p>}
      <div><h4 className="mb-1.5 text-sm font-semibold">Règlements</h4><Table empty="Aucun règlement." head={[{ h: 'Date' }, { h: 'Mode' }, { h: 'Référence', hide: true }, { h: 'Montant', r: true }, { h: '' }]} rows={s.payments.map((p: any) => [dfr(p.paid_on), p.cancelled_at ? <span key="m" className="text-ink-500 line-through">{p.method_label}</span> : p.method_label, p.reference, mad(p.amount_cents), p.cancelled_at ? <Muted key="a">{p.cancel_reason}</Muted> : live && p.kind === 'paiement' && can('store.manage') ? <button key="a" className="text-xs text-brand-700 underline" onClick={() => setFix(p)}>Corriger le mode</button> : ''])} />{s.rest_cents > 0 && live && <p className="mt-1.5 text-sm font-medium text-amber-800">Reste à payer : {mad(s.rest_cents)}</p>}</div>
      {s.returns.length > 0 && <div><h4 className="mb-1.5 text-sm font-semibold">Retours</h4><ul className="text-sm">{s.returns.map((r: any) => <li key={r.id}>{r.number} du {dfr(r.return_date)} : {mad(r.amount_cents)}</li>)}</ul></div>}
    </div>}
    {pay && s && <PayModal sale={s} onClose={() => setPay(false)} onDone={refresh} />}{fix && <FixModal payment={fix} onClose={() => setFix(null)} onDone={refresh} />}
  </Modal>;
}
function PayModal({ sale, onClose, onDone }: { sale: any; onClose: () => void; onDone: () => void }) {
  const p = usePayments(sale.rest_cents); const { act, busy } = useAct(); const errors = [...payErrors(p.rows, sale.rest_cents), ...(payTotal(p.rows) <= 0 ? ['Indiquez un montant.'] : [])];
  const save = async () => { if (await act(() => api.post(`/store/sales/${sale.id}/payments`, { payments: toPayments(p.rows) }), 'Règlement enregistré')) { onDone(); onClose(); } };
  return <Modal open onClose={onClose} title={`Encaisser : ${sale.number}`} footer={<><Button onClick={onClose}>Fermer</Button><Button variant="primary" disabled={busy || !!errors.length} onClick={save}>Encaisser {mad(payTotal(p.rows))}</Button></>}><div className="space-y-3"><p className="text-sm">Reste dû : <b>{mad(sale.rest_cents)}</b></p><Payments state={p} due={sale.rest_cents} customer={sale.customer_id ? { id: sale.customer_id } : null} /><Warn errors={errors} /></div></Modal>;
}
function FixModal({ payment, onClose, onDone }: { payment: any; onClose: () => void; onDone: () => void }) {
  const { meta } = useStore(); const { act, busy } = useAct(); const [m, setM] = useState(''); const [ref, setRef] = useState(''); const [why, setWhy] = useState('');
  const save = async () => { if (await act(() => api.post(`/store/sale-payments/${payment.id}/correct`, { method_id: Number(m), reference: ref || null, reason: why }), 'Mode de paiement corrigé')) { onDone(); onClose(); } };
  return <Modal open onClose={onClose} title="Corriger le mode de paiement" footer={<><Button onClick={onClose}>Fermer</Button><Button variant="primary" disabled={busy || !m || why.trim().length < 5} onClick={save}>Corriger</Button></>}><div className="space-y-3"><p className="text-sm">{payment.method_label}, {mad(payment.amount_cents)}. L’ancien règlement reste visible, barré, et le nouveau crédite le bon compte.</p>
    <Field label="Mode de paiement réel"><Select value={m} onChange={setM} placeholder="— Choisir —" options={meta.payment_methods.filter((x) => x.active && x.id !== payment.method_id).map((x) => ({ value: x.id, label: x.label }))} /></Field><Field label="Référence"><input className={inputCls} value={ref} onChange={(e) => setRef(e.target.value)} /></Field><Field label="Motif (5 caractères minimum)"><input className={inputCls} value={why} onChange={(e) => setWhy(e.target.value)} /></Field></div></Modal>;
}

// ------------------------------------------------------------ Avoirs
function Credits() {
  const { can } = useApp(); const [all, setAll] = useState(false); const d = useLoad<any[]>(() => api.get('/store/credit-notes' + qs({ open: all ? '' : 1 })), [all]); const [refund, setRefund] = useState<any>(null);
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />; if (!d.data) return <Spinner />;
  return <><DataTable rows={d.data} empty="Aucun avoir disponible." toolbar={<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Afficher aussi les avoirs soldés</label>} columns={[
    { key: 'number', label: 'Avoir', className: 'whitespace-nowrap' }, { key: 'issued_on', label: 'Émis le', render: (r) => dfr(r.issued_on) }, { key: 'customer', label: 'Client', render: (r) => r.customer ?? <Muted>Non identifié</Muted> }, { key: 'return_number', label: 'Retour', hideOnMobile: true }, { key: 'amount_cents', label: 'Montant', align: 'right', render: (r) => mad(r.amount_cents), hideOnMobile: true }, { key: 'rest_cents', label: 'Disponible', align: 'right', render: (r) => <b className="font-medium">{mad(r.rest_cents)}</b> },
    { key: 'act', label: '', render: (r) => r.rest_cents > 0 && can('store.manage') && <Button size="sm" onClick={() => setRefund(r)}>Rembourser</Button> }]} />
    <p className="mt-2 text-xs text-ink-500">Un avoir s’utilise à la caisse : « Utiliser un avoir » dans le règlement d’une vente.</p>
    {refund && <RefundModal note={refund} onClose={() => setRefund(null)} onDone={d.reload} />}</>;
}
function RefundModal({ note, onClose, onDone }: { note: any; onClose: () => void; onDone: () => void }) {
  const { meta } = useStore(); const { act, busy } = useAct(); const methods = meta.payment_methods.filter((x) => x.active); const [m, setM] = useState(String(methods[0]?.id ?? '')); const [ref, setRef] = useState('');
  const save = async () => { if (await act((x) => api.post(`/store/credit-notes/${note.id}/refund`, { method_id: Number(m), reference: ref || null, note: x.note }), 'Avoir remboursé')) { onDone(); onClose(); } };
  return <Modal open onClose={onClose} title={`Rembourser l’avoir ${note.number}`} footer={<><Button onClick={onClose}>Fermer</Button><Button variant="primary" disabled={busy || !m} onClick={save}>Rembourser {mad(note.rest_cents)}</Button></>}><div className="space-y-3"><p className="text-sm">Le solde de {mad(note.rest_cents)} est rendu au client et l’avoir est soldé.</p><Field label="Mode de remboursement"><Select value={m} onChange={setM} options={methods.map((x) => ({ value: x.id, label: x.label }))} /></Field><Field label="Référence"><input className={inputCls} value={ref} onChange={(e) => setRef(e.target.value)} /></Field></div></Modal>;
}
