import { useState } from 'react';
import { api, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { DeleteLink } from '../lib/deletion';
import { useRef_, opts, invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, ErrorBox, Field, Modal, PageHeader, Select, Spinner, Stat, inputCls, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { dfr, dtfr, mad, todayISO, STATUS_LABELS } from '../lib/format';

const STATUSES = ['prevue', 'due', 'partiellement_encaissee', 'encaissee', 'en_retard', 'annulee'];

export function revenueFields(cats: any[], tps: any[], deps: any[], contracts: any[], validated = false): FieldSpec[] {
  return [
    { name: 'reference', label: 'Référence', half: true, help: 'Laisser vide pour une numérotation automatique' },
    { name: 'op_date', label: "Date de l'opération", type: 'date', required: true, half: true },
    { name: 'category_id', label: 'Catégorie', type: 'select', required: true, options: opts(cats, 'name', (c) => c.kind === 'recette' && c.active), half: true },
    { name: 'third_party_id', label: 'Tiers concerné', type: 'select', options: opts(tps), half: true },
    { name: 'department_id', label: 'Département', type: 'select', options: opts(deps), half: true },
    { name: 'contract_id', label: 'Contrat lié', type: 'select', options: opts(contracts.filter((c) => c.direction === 'recette'), 'title'), half: true },
    { name: 'planned_cents', label: 'Montant prévu', type: 'money', half: true, help: 'Prévision (non exigible)' },
    { name: 'due_cents', label: 'Montant facturé / dû', type: 'money', half: true, help: 'Montant exigible auprès du tiers' },
    { name: 'due_date', label: "Date d'échéance", type: 'date', half: true },
    { name: 'payment_method', label: 'Mode de paiement', type: 'select', half: true, options: ['Virement', 'Chèque', 'Espèces', 'Carte', 'Effet', 'Autre'].map((x) => ({ value: x, label: x })) },
    { name: 'attachment_id', label: 'Justificatif', type: 'file' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
    ...(validated ? [{ name: 'reason', label: 'Motif de la modification (opération validée)', type: 'textarea' as const, required: true }] : []),
  ];
}

export default function Revenues() {
  const { season, can } = useApp(); const toast = useToast();
  const [f, setF] = useState({ from: '', to: '', category_id: '', status: '' });
  const from = f.from || season?.start_date, to = f.to || season?.end_date;
  const list = useLoad(() => api.get('/revenues' + qs({ ...f, from, to })), [f, from, to]);
  const cats = useRef_('/categories'); const tps = useRef_('/third-parties'); const deps = useRef_('/departments'); const contracts = useRef_('/contracts');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const rows = list.data ?? [];
  const live = rows.filter((r: any) => r.status !== 'annulee');
  const sum = (k: string) => live.reduce((s: number, r: any) => s + (r[k] ?? 0), 0);
  const overdue = live.filter((r: any) => r.status === 'en_retard').reduce((s: number, r: any) => s + (r.remaining_cents ?? 0), 0);

  return (
    <>
      <PageHeader title="Recettes et créances" subtitle="Une recette prévue, un montant dû et une somme encaissée sont suivis séparément."
        actions={can('finance.write') && <Button variant="primary" onClick={() => setCreating(true)}>Nouvelle recette</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-5">
        <Stat label="Prévu" value={mad(sum('planned_cents'), { compact: true })} /><Stat label="Facturé / dû" value={mad(sum('due_cents'), { compact: true })} />
        <Stat label="Encaissé" value={mad(sum('received_cents'), { compact: true })} /><Stat label="Reste à recouvrer" value={mad(sum('remaining_cents'), { compact: true })} />
        <Stat label="Dont en retard" value={<span className={overdue ? 'text-red-700' : ''}>{mad(overdue, { compact: true })}</span>} />
      </div>
      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data ? <Spinner /> : (
        <DataTable deletable={{ entity: 'revenues', onDone: list.reload }} rows={rows} onRowClick={(r) => setOpenId(r.id)} initialSort={{ key: 'op_date', dir: -1 }}
          toolbar={<>
            <Field label="Du"><input type="date" className={inputCls} value={from ?? ''} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
            <Field label="Au"><input type="date" className={inputCls} value={to ?? ''} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
            <Field label="Catégorie"><Select value={f.category_id} onChange={(v) => setF({ ...f, category_id: v })} options={opts(cats, 'name', (c) => c.kind === 'recette')} placeholder="Toutes" /></Field>
            <Field label="Statut"><Select value={f.status} onChange={(v) => setF({ ...f, status: v })} options={STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] }))} placeholder="Tous" /></Field>
          </>}
          columns={[
            { key: 'reference', label: 'Réf.', className: 'whitespace-nowrap' }, { key: 'op_date', label: 'Date', render: (r) => dfr(r.op_date), className: 'whitespace-nowrap' },
            { key: 'category_name', label: 'Catégorie' }, { key: 'third_party_name', label: 'Tiers', hideOnMobile: true },
            { key: 'planned_cents', label: 'Prévu', align: 'right', render: (r) => mad(r.planned_cents), hideOnMobile: true },
            { key: 'due_cents', label: 'Dû', align: 'right', render: (r) => mad(r.due_cents) },
            { key: 'received_cents', label: 'Encaissé', align: 'right', render: (r) => mad(r.received_cents) },
            { key: 'remaining_cents', label: 'Reste', align: 'right', render: (r) => mad(r.remaining_cents) },
            { key: 'due_date', label: 'Échéance', render: (r) => dfr(r.due_date), hideOnMobile: true },
            { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} />, searchValue: (r) => STATUS_LABELS[r.status] },
            { key: 'validated_at', label: 'Validation', render: (r) => (r.validated_at ? <Badge tone="good">Validée</Badge> : <Badge tone="neutral">À valider</Badge>), hideOnMobile: true },
          ]} />
      )}
      <FormModal open={creating} onClose={() => setCreating(false)} title="Nouvelle recette" wide fields={revenueFields(cats, tps, deps, contracts)} initial={{ op_date: todayISO() }}
        onSubmit={async (p) => { await api.post('/revenues', p); toast('Recette enregistrée.'); list.reload(); }} />
      {openId && <RevenueDetail id={openId} onClose={() => setOpenId(null)} onChanged={() => { list.reload(); invalidateRefs('/contracts'); }} refs={{ cats, tps, deps, contracts }} />}
    </>
  );
}

function RevenueDetail({ id, onClose, onChanged, refs }: { id: number; onClose: () => void; onChanged: () => void; refs: any }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const d = useLoad(() => api.get(`/revenues/${id}`), [id]);
  const accounts = useRef_('/accounts');
  const [editing, setEditing] = useState(false);
  const [rc, setRc] = useState<any>(null);
  const r = d.data;
  const reload = () => { d.reload(); onChanged(); };
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); reload(); } catch (e) { toast(errorText(e), 'bad'); } };
  return (
    <Modal open onClose={onClose} title={r ? `Recette ${r.reference}` : 'Recette'} wide
      footer={r && <>
        <span className="mr-auto"><DeleteLink entity="revenues" id={r.id} label="Supprimer la recette" className="text-sm text-red-700 hover:underline" onDone={() => { onChanged(); onClose(); }} /></span>
        {can('finance.write') && !r.cancelled && <Button onClick={() => setEditing(true)}>Modifier</Button>}
        {can('finance.validate') && !r.validated_at && !r.cancelled && <Button onClick={async () => { if ((await confirm({ title: 'Valider la recette', message: 'Une fois validée, toute modification exigera un motif et une habilitation spécifique.' })).ok) run(() => api.post(`/revenues/${id}/validate`), 'Recette validée.'); }}>Valider</Button>}
        {can('finance.write') && !r.cancelled && <Button variant="danger" onClick={async () => { const c = await confirm({ title: 'Annuler la recette', message: "La recette sera conservée avec le statut « annulée » et exclue des calculs.", reason: 'required', danger: true }); if (c.ok) run(() => api.post(`/revenues/${id}/cancel`, { reason: c.reason }), 'Recette annulée.'); }}>Annuler la recette</Button>}
        {can('finance.write') && !r.cancelled && r.due_cents != null && r.remaining_cents > 0 && <Button variant="primary" onClick={() => setRc({ receipt_date: todayISO(), amount: (r.remaining_cents / 100).toFixed(2).replace('.', ','), account_id: accounts[0]?.id ?? '', method: r.payment_method ?? '' })}>Enregistrer un encaissement</Button>}
      </>}>
      {d.loading ? <Spinner /> : d.error ? <ErrorBox error={d.error} /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2"><Badge status={r.status} />{r.validated_at ? <Badge tone="good">Validée par {r.validated_by_name} le {dtfr(r.validated_at)}</Badge> : <Badge tone="neutral">Non validée</Badge>}<Badge tone="neutral">Origine : {r.data_origin}</Badge></div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
            {[['Date', dfr(r.op_date)], ['Catégorie', r.category_name], ['Tiers', r.third_party_name ?? '—'], ['Département', r.department_name ?? '—'], ['Contrat', r.contract_title ?? '—'], ['Mode de paiement', r.payment_method ?? '—'],
              ['Prévu', mad(r.planned_cents)], ['Dû', mad(r.due_cents)], ['Échéance', dfr(r.due_date)], ['Encaissé', mad(r.received_cents)], ['Reste à encaisser', mad(r.remaining_cents)],
              ['Justificatif', r.attachment_id ? <a className="text-brand-700 underline" href={`/api/attachments/${r.attachment_id}`}>Télécharger</a> : '—']].map(([k, v]) => <div key={k as string}><dt className="text-xs text-ink-500">{k}</dt><dd>{v}</dd></div>)}
          </dl>
          {r.notes && <p className="rounded bg-stone-50 p-2 text-sm">{r.notes}</p>}
          <Card title="Encaissements" pad={false}>
            <table className="min-w-full text-sm"><thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5 text-left">Date</th><th className="px-3 text-left">Compte</th><th className="px-3 text-left">Mode</th><th className="px-3 text-right">Montant</th><th className="px-3 text-left">Rapprochement</th><th /></tr></thead>
              <tbody className="divide-y divide-stone-100">{r.receipts.map((x: any) => (
                <tr key={x.id}><td className="px-3 py-1.5">{dfr(x.receipt_date)}</td><td className="px-3">{x.account_name}</td><td className="px-3">{x.method ?? '—'}</td><td className="px-3 text-right tabular-nums">{mad(x.amount_cents)}</td>
                  <td className="px-3">{x.movement_id ? <Badge tone="good">Rapproché</Badge> : <Badge tone="neutral">Non rapproché</Badge>}</td>
                  <td className="px-3 text-right"><DeleteLink entity="revenue_receipts" id={x.id} onDone={reload} /></td></tr>
              ))}{!r.receipts.length && <tr><td colSpan={6} className="px-3 py-4 text-center text-ink-500">{r.due_cents == null ? "Aucun montant dû : la recette est encore prévisionnelle." : 'Aucun encaissement.'}</td></tr>}</tbody></table>
          </Card>
        </div>
      )}
      {r && <FormModal open={editing} onClose={() => setEditing(false)} title={`Modifier ${r.reference}`} wide fields={revenueFields(refs.cats, refs.tps, refs.deps, refs.contracts, !!r.validated_at)} initial={r}
        onSubmit={async (p) => { await api.put(`/revenues/${id}`, p); toast('Recette modifiée.'); reload(); }} />}
      <Modal open={!!rc} onClose={() => setRc(null)} title="Nouvel encaissement" footer={<><Button onClick={() => setRc(null)}>Annuler</Button><Button variant="primary" onClick={async () => {
        const c = Math.round(Number(String(rc.amount).replace(/\s/g, '').replace(',', '.')) * 100);
        if (!c || c <= 0) return toast('Montant invalide.', 'bad');
        try { await api.post(`/revenues/${id}/receipts`, { receipt_date: rc.receipt_date, amount_cents: c, account_id: Number(rc.account_id), method: rc.method || null }); toast('Encaissement enregistré.'); setRc(null); reload(); } catch (e) { toast(errorText(e), 'bad'); }
      }}>Enregistrer</Button></>}>
        {rc && <div className="grid grid-cols-2 gap-3">
          <Field label="Date d'encaissement"><input type="date" className={inputCls} value={rc.receipt_date} onChange={(e) => setRc({ ...rc, receipt_date: e.target.value })} /></Field>
          <Field label="Montant (MAD)" help={`Reste dû : ${mad(r?.remaining_cents)}`}><input inputMode="decimal" className={inputCls + ' text-right'} value={rc.amount} onChange={(e) => setRc({ ...rc, amount: e.target.value })} /></Field>
          <Field label="Compte"><Select value={rc.account_id} onChange={(v) => setRc({ ...rc, account_id: v })} options={opts(accounts)} /></Field>
          <Field label="Mode"><Select value={rc.method} onChange={(v) => setRc({ ...rc, method: v })} options={['Virement', 'Chèque', 'Espèces', 'Carte', 'Effet', 'Autre'].map((x) => ({ value: x, label: x }))} placeholder="—" /></Field>
        </div>}
      </Modal>
    </Modal>
  );
}
