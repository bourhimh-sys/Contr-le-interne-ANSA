// 7. Commandes des clients : réservation du stock, préparation, remise (la remise crée la vente).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useApp, useLoad } from '../../lib/hooks';
import { Button, ErrorBox, Field, Modal, Select, Spinner, inputCls, useConfirm } from '../../components/ui';
import { DataTable } from '../../components/DataTable';
import { centsToInput, dfr, mad } from '../../lib/format';
import { useDeleteOrder, CustomerPicker, DocLink, Facts, Line, Lines, Money, Notice, Pager, Payments, SearchBox, State, Table, VariantPicker, Warn, addLine, cents, int, lineErrors, newKey, payErrors, payTotal, toPayments, totalsOf, useAct, useDebounced, usePaged, usePayments, useStore } from './shared';

export default function Orders() {
  const { can } = useApp(); const { meta } = useStore(); const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const dq = useDebounced(q.trim()); const d = usePaged('/store/orders', { q: dq, status }); const [open, setOpen] = useState<number | null>(null); const [edit, setEdit] = useState<any>(null); const { remove } = useDeleteOrder('orders');
  return <>
    <div className="mb-3 flex flex-wrap items-end gap-2"><SearchBox value={q} onChange={setQ} placeholder="N° de commande ou client" /><Select className="!w-[calc(50%-4px)] sm:!w-52" aria-label="Statut" value={status} onChange={setStatus} placeholder="Tous les statuts" options={[...Object.entries(meta.labels.order).map(([value, label]) => ({ value, label: label as string })), { value: 'archivees', label: 'Archivées' }]} />{can('store.sell') && <Button variant="primary" className="ml-auto" onClick={() => setEdit({})}>Nouvelle commande</Button>}</div>
    {d.error ? <ErrorBox error={d.error} onRetry={d.reload} /> : !d.data ? <Spinner /> : <>
      <DataTable searchable={false} pageSize={d.size} rows={d.data.rows} onRowClick={(r: any) => setOpen(r.id)} empty="Aucune commande client." columns={[{ key: 'number', label: 'Numéro', className: 'whitespace-nowrap' }, { key: 'order_date', label: 'Date', render: (r) => dfr(r.order_date) }, { key: 'customer', label: 'Client' }, { key: 'items', label: 'Articles', className: 'min-w-[200px]', hideOnMobile: true }, { key: 'expected_date', label: 'Prévue le', render: (r) => dfr(r.expected_date), hideOnMobile: true }, { key: 'net_cents', label: 'Montant', align: 'right', render: (r) => mad(r.net_cents) }, { key: 'status', label: 'Statut', render: (r) => <><State kind="order" value={r.status} />{can('store.validate') && r.status === 'annulee' && !r.archived_at && <button type="button" className="ml-2 text-xs text-red-700 underline" onClick={(e) => { e.stopPropagation(); remove(r).then((x) => x && d.reload()); }}>Supprimer</button>}</> }]} />
      <Pager total={d.data.total} page={d.page} size={d.size} onPage={d.setPage} /></>}
    {open && <OrderModal id={open} onClose={() => setOpen(null)} onChange={d.reload} onEdit={(o) => { setOpen(null); setEdit(o); }} />}
    {edit && <EditOrder order={edit.id ? edit : null} onClose={() => setEdit(null)} onDone={(o) => { setEdit(null); d.reload(); setOpen(o.id); }} />}
  </>;
}

function EditOrder({ order, onClose, onDone }: { order: any | null; onClose: () => void; onDone: (o: any) => void }) {
  const { can } = useApp(); const { meta } = useStore(); const items = useLoad<any[]>(() => api.get('/store/sellable'), []); const { act, busy } = useAct(); const [key] = useState(newKey); const [err, setErr] = useState('');
  const [customer, setCustomer] = useState<any>(order ? { id: order.customer_id, name: order.customer, code: order.customer_code } : null); const [expected, setExpected] = useState(order?.expected_date ?? ''); const [notes, setNotes] = useState(order?.notes ?? ''); const [discount, setDiscount] = useState(order?.discount_cents ? centsToInput(order.discount_cents) : ''); const [why, setWhy] = useState('');
  const [lines, setLines] = useState<Line[]>(() => (order?.lines ?? []).map((l: any) => ({ variant_id: l.variant_id, label: l.label, sku: l.sku, qty: String(l.qty), price: centsToInput(l.unit_price_cents), list_price: l.unit_price_cents, discount: '', available: l.available }))); const t = totalsOf(lines, discount);
  const errors = [...(!customer ? ['Choisissez le client.'] : []), ...lineErrors(lines, discount)]; const confirmed = order?.status === 'confirmee';
  const save = async (confirm: boolean) => {
    setErr(''); const body = { customer_id: customer.id, order_date: order?.order_date ?? null, expected_date: expected || null, lines: lines.map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty), unit_price_cents: cents(l.price) })), discount_cents: cents(discount) || null, discount_reason: why || null, notes: notes || null, confirm: confirm && !confirmed };
    const r = await act(() => (order ? api.put(`/store/orders/${order.id}`, body) : api.post('/store/orders', { ...body, client_ref: key })), 'Commande enregistrée', setErr); if (r) onDone(r);
  };
  return <Modal open wide onClose={onClose} title={order ? `Modifier la commande ${order.number}` : 'Nouvelle commande client'} footer={<><Button onClick={onClose}>Fermer</Button><Button disabled={busy || !!errors.length} onClick={() => save(false)}>{confirmed ? 'Enregistrer' : 'Enregistrer sans réserver'}</Button>{!confirmed && <Button variant="primary" disabled={busy || !!errors.length} onClick={() => save(true)}>Confirmer et réserver le stock</Button>}</>}>
    <div className="space-y-4"><CustomerPicker optional={false} value={customer} onChange={setCustomer} />{items.error ? <ErrorBox error={items.error} /> : <VariantPicker items={items.data ?? []} onPick={(v) => setLines(addLine(lines, v))} />}
      <Lines lines={lines} onChange={setLines} editPrice={can('store.manage')} withDiscount={false} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3"><Field label="Retrait prévu le"><input type="date" className={inputCls} min={meta.today} value={expected} onChange={(e) => setExpected(e.target.value)} /></Field><Field label="Remise (MAD)"><Money label="Remise sur la commande" value={discount} onChange={setDiscount} /></Field>{cents(discount) > 0 && <Field label="Motif de la remise"><input className={inputCls} value={why} onChange={(e) => setWhy(e.target.value)} /></Field>}<Field label="Observation" className="sm:col-span-3"><input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field></div>
      <div className="text-right text-base font-semibold">Total : {mad(t.net)}</div>{lines.length > 0 && <Warn errors={errors} />}{err && <Notice tone="bad">{err}</Notice>}</div>
  </Modal>;
}

function OrderModal({ id, onClose, onChange, onEdit }: { id: number; onClose: () => void; onChange: () => void; onEdit: (o: any) => void }) {
  const { can } = useApp(); const ask = useConfirm(); const { act, busy } = useAct(); const d = useLoad<any>(() => api.get(`/store/orders/${id}`), [id]); const [deliver, setDeliver] = useState(false); const o = d.data; const refresh = () => { d.reload(); onChange(); };
  const step = async (path: string, done: string, body = {}) => { if (await act(() => api.post(`/store/orders/${id}/${path}`, body), done)) refresh(); };
  const cancel = async () => { const a = await ask({ title: `Annuler la commande ${o.number}`, danger: true, confirmLabel: 'Annuler la commande', reason: 'required', message: 'Le stock réservé est libéré.' }); if (a.ok) step('cancel', 'Commande annulée', { reason: a.reason }); };
  const live = o && !['livree', 'annulee'].includes(o.status); const sell = can('store.sell');
  return <Modal open wide onClose={onClose} title={o ? `Commande ${o.number}` : 'Commande'} footer={o && live && <>{sell && <Button variant="danger" disabled={busy} onClick={cancel}>Annuler la commande</Button>}{sell && o.status !== 'prete' && <Button onClick={() => onEdit(o)}>Modifier</Button>}{sell && o.status === 'en_attente' && <Button variant="primary" disabled={busy} onClick={() => step('confirm', 'Commande confirmée, stock réservé')}>Confirmer et réserver</Button>}{o.status === 'confirmee' && (sell || can('store.stock')) && <Button disabled={busy} onClick={() => step('ready', 'Commande prête')}>Marquer prête</Button>}{sell && o.status !== 'en_attente' && <Button variant="primary" onClick={() => setDeliver(true)}>Remettre au client</Button>}</>}>
    {d.error ? <ErrorBox error={d.error} /> : !o ? <Spinner /> : <div className="space-y-4"><Facts cols={4} rows={[['Statut', <State key="s" kind="order" value={o.status} />], ['Client', `${o.customer} (${o.customer_code})`], ['Date', dfr(o.order_date)], ['Retrait prévu', dfr(o.expected_date)], ['Saisie par', o.created_by_name], ...(o.sale_number ? [['Vente', can('store.finance.read') || sell ? <Link key="v" className="text-brand-700 underline" to={`/store/ventes-detail?vue=journal&vente=${o.sale_id}`}>{o.sale_number}</Link> : o.sale_number] as [any, any]] : []), ...(o.cancel_reason ? [['Motif d’annulation', o.cancel_reason] as [any, any]] : []), ...(o.notes ? [['Observation', o.notes] as [any, any]] : [])]} />
      <Table head={[{ h: 'Article' }, { h: 'Qté', r: true }, { h: 'Prix', r: true }, { h: 'Montant', r: true }, { h: 'Disponible', r: true }]} rows={o.lines.map((l: any) => [l.label, int(l.qty), mad(l.unit_price_cents), mad(l.gross_cents), <span key="a" className={live && l.available < l.qty ? 'font-medium text-red-700' : ''}>{int(l.available)}</span>])} foot={['Total', int(o.units), '', mad(o.net_cents), '']} />{o.discount_cents > 0 && <p className="text-sm text-ink-600">Remise comprise : {mad(o.discount_cents)}</p>}
      {o.sale_id && sell && <DocLink href={`/store/sales/${o.sale_id}/receipt`}>Ticket (PDF)</DocLink>}</div>}
    {deliver && o && <Deliver o={o} onClose={() => setDeliver(false)} onDone={refresh} />}
  </Modal>;
}
function Deliver({ o, onClose, onDone }: { o: any; onClose: () => void; onDone: () => void }) {
  const { meta } = useStore(); const p = usePayments(o.net_cents); const { act, busy } = useAct(); const [due, setDue] = useState(''); const rest = o.net_cents - payTotal(p.rows); const errors = [...payErrors(p.rows, o.net_cents), ...(rest > 0 && !due ? ['Indiquez la date à laquelle le reste sera payé.'] : [])];
  const save = async () => { if (await act((x) => api.post(`/store/orders/${o.id}/deliver`, { payments: toPayments(p.rows), due_date: rest > 0 ? due : null, force_note: x.force_note }), (r: any) => `Commande remise, vente ${r.sale_number} enregistrée`)) { onDone(); onClose(); } };
  return <Modal open onClose={onClose} title={`Remettre ${o.number}`} footer={<><Button onClick={onClose}>Fermer</Button><Button variant="primary" disabled={busy || !!errors.length} onClick={save}>Enregistrer la vente</Button></>}><div className="space-y-3"><p className="text-sm">À payer : <b>{mad(o.net_cents)}</b>. Le stock est déduit et la recette enregistrée.</p><Payments state={p} due={o.net_cents} customer={{ id: o.customer_id }} />{rest > 0 && <Field label="Reste à payer le"><input type="date" min={meta.today} className={inputCls} value={due} onChange={(e) => setDue(e.target.value)} /></Field>}<Warn errors={errors} /></div></Modal>;
}
