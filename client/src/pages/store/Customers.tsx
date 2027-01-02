// 8. Clients : fiches, historique, confidentialité (effacement à la demande).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/hooks';
import { Button, ErrorBox, Modal, Spinner, useConfirm } from '../../components/ui';
import { DataTable } from '../../components/DataTable';
import { FieldSpec, FormModal } from '../../components/FormModal';
import { dfr, mad } from '../../lib/format';
import { DocLink, Facts, Muted, Pager, SearchBox, State, Table, int, useAct, useDebounced, usePaged } from './shared';

const FIELDS: FieldSpec[] = [{ name: 'last_name', label: 'Nom', required: true, half: true }, { name: 'first_name', label: 'Prénom', half: true }, { name: 'phone', label: 'Téléphone', half: true }, { name: 'email', label: 'E-mail', type: 'email', half: true }, { name: 'address', label: 'Adresse', help: 'À remplir uniquement si une livraison est prévue.' }];
export default function Customers() {
  const [q, setQ] = useState(''); const dq = useDebounced(q.trim()); const d = usePaged('/store/customers', { q: dq }); const [open, setOpen] = useState<number | null>(null); const [edit, setEdit] = useState<any>(null);
  return <>
    <div className="mb-3 flex flex-wrap items-end gap-2"><SearchBox value={q} onChange={setQ} placeholder="Nom, téléphone ou n° de commande" /><div className="ml-auto flex gap-2"><DocLink download href="/store/customers/export">Exporter (Excel)</DocLink><Button variant="primary" onClick={() => setEdit({})}>Nouveau client</Button></div></div>
    {d.error ? <ErrorBox error={d.error} onRetry={d.reload} /> : !d.data ? <Spinner /> : <><DataTable searchable={false} pageSize={d.size} rows={d.data.rows} onRowClick={(r: any) => setOpen(r.id)} empty="Aucun client. Les ventes restent possibles sans client identifié." columns={[{ key: 'code', label: 'Identifiant', hideOnMobile: true }, { key: 'name', label: 'Nom et prénom' }, { key: 'phone', label: 'Téléphone' }, { key: 'sales_count', label: 'Achats', align: 'right', render: (r) => int(r.sales_count) }, { key: 'orders_count', label: 'Commandes', align: 'right', render: (r) => int(r.orders_count), hideOnMobile: true }, { key: 'total_net_cents', label: 'Total acheté', align: 'right', render: (r) => mad(r.total_net_cents) }, { key: 'last_purchase', label: 'Dernier achat', render: (r) => dfr(r.last_purchase), hideOnMobile: true }, { key: 'rest_cents', label: 'Reste dû', align: 'right', hideOnMobile: true, render: (r) => (r.rest_cents ? <span className="font-medium text-amber-800">{mad(r.rest_cents)}</span> : '—') }]} /><Pager total={d.data.total} page={d.page} size={d.size} onPage={d.setPage} /></>}
    <p className="mt-2 text-xs text-ink-500">Ne demandez que les informations utiles. En caisse, le téléphone est masqué ; les données d’un client peuvent être effacées à sa demande depuis sa fiche.</p>
    {open && <Detail id={open} onClose={() => setOpen(null)} onChange={d.reload} onEdit={(k) => { setOpen(null); setEdit(k); }} />}
    {edit && <FormModal open onClose={() => setEdit(null)} title={edit.id ? `Modifier ${edit.name}` : 'Nouveau client'} fields={FIELDS} initial={edit} onSubmit={async (v) => { if (edit.id) await api.put(`/store/customers/${edit.id}`, v); else await api.post('/store/customers', v); d.reload(); }} />}
  </>;
}
function Detail({ id, onClose, onChange, onEdit }: { id: number; onClose: () => void; onChange: () => void; onEdit: (k: any) => void }) {
  const d = useLoad<any>(() => api.get(`/store/customers/${id}`), [id]); const ask = useConfirm(); const { act, busy } = useAct(); const k = d.data;
  const erase = async () => { const a = await ask({ title: 'Effacer les données personnelles', danger: true, confirmLabel: 'Effacer définitivement', reason: 'required', message: 'Nom, téléphone, e-mail et adresse sont effacés sans retour possible. Les ventes restent, rattachées à « Client anonymisé ».' }); if (a.ok && (await act(() => api.post(`/store/customers/${id}/anonymize`, { reason: a.reason }), 'Données effacées'))) { d.reload(); onChange(); } };
  return <Modal open wide onClose={onClose} title={k ? k.name : 'Client'} footer={k && !k.anonymized_at && <><Button variant="danger" disabled={busy} onClick={erase}>Effacer les données</Button><Button onClick={() => onEdit(k)}>Modifier</Button></>}>
    {d.error ? <ErrorBox error={d.error} /> : !k ? <Spinner /> : <div className="space-y-4"><Facts cols={4} rows={[['Identifiant', k.code], ['Téléphone', k.phone], ['E-mail', k.email], ['Adresse', k.address], ['Total des achats', mad(k.total_net_cents)], ['Nombre d’achats', int(k.sales_count)], ['Commandes', int(k.orders_count)], ['Dernier achat', dfr(k.last_purchase)], ['Reste dû', mad(k.rest_cents)], ['Avoir disponible', mad(k.credit_cents)], ['Client depuis', dfr(k.created_at)]]} />
      <h4 className="text-sm font-semibold">Historique des achats</h4><Table empty="Aucun achat." head={[{ h: 'Vente' }, { h: 'Date' }, { h: 'Articles', hide: true }, { h: 'Net', r: true }, { h: 'Situation' }]} rows={k.sales.map((s: any) => [<Link key="n" className="text-brand-700 underline" to={`/store/ventes-detail?vue=journal&vente=${s.id}`}>{s.number}</Link>, dfr(s.sale_date), s.items, mad(s.net_cents), <State key="s" kind="sale" value={s.state} />])} />
      {k.orders.length > 0 && <><h4 className="text-sm font-semibold">Commandes</h4><Table head={[{ h: 'Commande' }, { h: 'Date' }, { h: 'Montant', r: true }, { h: 'Statut' }]} rows={k.orders.map((o: any) => [o.number, dfr(o.order_date), mad(o.net_cents), <State key="s" kind="order" value={o.status} />])} /></>}
      {k.returns.length > 0 && <><h4 className="text-sm font-semibold">Retours</h4><Table head={[{ h: 'Retour' }, { h: 'Date' }, { h: 'Articles', hide: true }, { h: 'Montant', r: true }]} rows={k.returns.map((r: any) => [<span key="n">{r.number} <Muted>{r.settlement_label}</Muted></span>, dfr(r.return_date), r.items, mad(r.amount_cents)])} /></>}</div>}
  </Modal>;
}
