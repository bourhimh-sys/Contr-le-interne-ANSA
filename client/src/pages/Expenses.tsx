import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Pending, useBudgetGuard, useConfirmed } from './expense-control';
import { api, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { DeleteLink } from '../lib/deletion';
import { useRef_, opts, invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, ErrorBox, Field, Modal, PageHeader, Select, Spinner, Stat, Tabs, inputCls, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { dfr, dtfr, mad, todayISO, STATUS_LABELS } from '../lib/format';

const STATUSES = ['engagee', 'acompte_verse', 'a_payer', 'partiellement_payee', 'payee', 'echue_impayee', 'annulee'];

function fields(cats: any[], tps: any[], deps: any[], contracts: any[], ycats: any[], validated = false): FieldSpec[] {
  return [
    { name: 'reference', label: 'Référence', half: true, help: 'Laisser vide pour une numérotation automatique' },
    { name: 'third_party_id', label: 'Fournisseur / bénéficiaire', type: 'select', options: opts(tps), half: true },
    { name: 'category_id', label: 'Catégorie budgétaire', type: 'select', required: true, options: opts(cats, 'name', (c) => c.kind === 'depense' && c.active), half: true },
    { name: 'department_id', label: 'Département', type: 'select', options: opts(deps), half: true },
    { name: 'contract_id', label: 'Contrat lié', type: 'select', options: opts(contracts.filter((c) => c.direction === 'depense'), 'title'), half: true },
    { name: 'youth_category_id', label: "Catégorie d'âge (formation)", type: 'select', options: opts(ycats), half: true },
    { name: 'commitment_date', label: "Date d'engagement", type: 'date', required: true, half: true },
    { name: 'committed_cents', label: 'Montant engagé', type: 'money', required: true, half: true },
    { name: 'invoiced_cents', label: 'Montant facturé / comptabilisé', type: 'money', half: true, help: 'Vide tant que la facture n\'est pas reçue' },
    { name: 'invoice_date', label: 'Date de facture (comptabilisation)', type: 'date', half: true },
    { name: 'due_date', label: "Date d'échéance", type: 'date', half: true },
    { name: 'approver_name', label: "Responsable ayant validé l'engagement", half: true },
    { name: 'attachment_id', label: 'Pièce justificative', type: 'file' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
    ...(validated ? [{ name: 'reason', label: 'Motif de la modification (opération validée)', type: 'textarea' as const, required: true }] : []),
  ];
}

export default function Expenses() {
  const { season, can } = useApp(); const toast = useToast();
  const [f, setF] = useState({ from: '', to: '', category_id: '', department_id: '', status: '' });
  const from = f.from || season?.start_date, to = f.to || season?.end_date;
  const list = useLoad(() => api.get('/expenses' + qs({ ...f, from, to })), [f, from, to]);
  const cats = useRef_('/categories'); const tps = useRef_('/third-parties'); const deps = useRef_('/departments'); const contracts = useRef_('/contracts'); const ycats = useRef_('/youth-categories');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null); const [sp, setSp] = useSearchParams(); const tab = sp.get('vue') === 'a-valider' ? 'a-valider' : 'toutes'; const [version, setVersion] = useState(0); const wait = useLoad<any>(() => api.get('/expenses/pending'), [version]); const guard = useBudgetGuard(); const changed = () => { list.reload(); setVersion((v) => v + 1); };
  const rows = list.data ?? [];
  const live = rows.filter((r: any) => r.status !== 'annulee');
  const sum = (k: string) => live.reduce((s: number, r: any) => s + (r[k] ?? 0), 0);
  const overdue = live.filter((r: any) => r.status === 'echue_impayee').reduce((s: number, r: any) => s + (r.remaining_cents ?? 0), 0);
  const refs = { cats, tps, deps, contracts, ycats };

  return (
    <>
      <PageHeader title="Dépenses et dettes fournisseurs" subtitle="Engagements, factures (charges comptabilisées) et décaissements sont distingués ; paiements partiels autorisés."
        actions={can('finance.write') && <Button variant="primary" onClick={() => setCreating(true)}>Nouvelle dépense</Button>} />
      <Tabs value={tab} onChange={(v) => setSp(v === 'toutes' ? {} : { vue: v })} tabs={[{ value: 'toutes', label: 'Toutes les dépenses' }, { value: 'a-valider', label: `À valider${wait.data ? ` (${wait.data.count})` : ''}` }]} />
      {tab === 'a-valider' ? <Pending version={version} onOpen={setOpenId} onChanged={changed} /> : <>
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-5">
        <Stat label="Engagé" value={mad(sum('committed_cents'), { compact: true })} /><Stat label="Comptabilisé" value={mad(sum('invoiced_cents'), { compact: true })} />
        <Stat label="Payé" value={mad(sum('paid_cents'), { compact: true })} /><Stat label="Reste à payer (facturé)" value={mad(sum('remaining_cents'), { compact: true })} />
        <Stat label="Dont échu impayé" value={<span className={overdue ? 'text-red-700' : ''}>{mad(overdue, { compact: true })}</span>} />
      </div>
      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {list.loading && !list.data ? <Spinner /> : (
        <DataTable deletable={{ entity: 'expenses', onDone: list.reload }} rows={rows} onRowClick={(r) => setOpenId(r.id)} initialSort={{ key: 'commitment_date', dir: -1 }}
          toolbar={<>
            <Field label="Du"><input type="date" className={inputCls} value={from ?? ''} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
            <Field label="Au"><input type="date" className={inputCls} value={to ?? ''} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
            <Field label="Catégorie"><Select value={f.category_id} onChange={(v) => setF({ ...f, category_id: v })} options={opts(cats, 'name', (c) => c.kind === 'depense')} placeholder="Toutes" /></Field>
            <Field label="Département"><Select value={f.department_id} onChange={(v) => setF({ ...f, department_id: v })} options={opts(deps)} placeholder="Tous" /></Field>
            <Field label="Statut"><Select value={f.status} onChange={(v) => setF({ ...f, status: v })} options={STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] }))} placeholder="Tous" /></Field>
          </>}
          columns={[
            { key: 'reference', label: 'Réf.', className: 'whitespace-nowrap' }, { key: 'commitment_date', label: 'Engagée le', render: (r) => dfr(r.commitment_date), className: 'whitespace-nowrap' },
            { key: 'third_party_name', label: 'Fournisseur' }, { key: 'category_name', label: 'Catégorie', hideOnMobile: true }, { key: 'department_name', label: 'Département', hideOnMobile: true },
            { key: 'committed_cents', label: 'Engagé', align: 'right', render: (r) => mad(r.committed_cents), hideOnMobile: true },
            { key: 'invoiced_cents', label: 'Facturé', align: 'right', render: (r) => mad(r.invoiced_cents) },
            { key: 'paid_cents', label: 'Payé', align: 'right', render: (r) => mad(r.paid_cents) },
            { key: 'due_date', label: 'Échéance', render: (r) => dfr(r.due_date), hideOnMobile: true },
            { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} />, searchValue: (r) => STATUS_LABELS[r.status] },
            { key: 'validated_at', label: 'Validation', render: (r) => (r.validated_at ? <Badge tone="good">Validée</Badge> : r.rejected_at ? <Badge tone="bad">Refusée</Badge> : <Badge tone="neutral">À valider</Badge>), hideOnMobile: true },
          ]} />
      )}
      </>}
      <FormModal open={creating} onClose={() => setCreating(false)} title="Nouvelle dépense" wide fields={fields(cats, tps, deps, contracts, ycats)} initial={{ commitment_date: todayISO() }}
        onSubmit={async (p) => { if (!(await guard(p as any))) throw new Error('Dépense non enregistrée : budget dépassé.'); await api.post('/expenses', p); toast(wait.data?.rules.validation ? 'Dépense enregistrée, à valider avant paiement.' : 'Dépense enregistrée.'); changed(); }} />
      {openId && <ExpenseDetail id={openId} onClose={() => setOpenId(null)} onChanged={() => { changed(); invalidateRefs('/contracts'); }} refs={refs} />}
    </>
  );
}

function ExpenseDetail({ id, onClose, onChanged, refs }: { id: number; onClose: () => void; onChanged: () => void; refs: any }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const d = useLoad(() => api.get(`/expenses/${id}`), [id]);
  const accounts = useRef_('/accounts');
  const [editing, setEditing] = useState(false);
  const [pay, setPay] = useState<any>(null);
  const e = d.data;
  const reload = () => { d.reload(); onChanged(); };
  const go = useConfirmed(); const guard = useBudgetGuard(); const blocked = !!e?.needs_validation && !e?.can_validate;
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); reload(); } catch (x) { toast(errorText(x), 'bad'); } };
  const cap = e ? (e.invoiced_cents ?? e.committed_cents) - e.paid_cents : 0;
  return (
    <Modal open onClose={onClose} title={e ? `Dépense ${e.reference}` : 'Dépense'} wide
      footer={e && <>
        <span className="mr-auto"><DeleteLink entity="expenses" id={e.id} label="Supprimer la dépense" className="text-sm text-red-700 hover:underline" onDone={() => { onChanged(); onClose(); }} /></span>
        {can('finance.write') && !e.cancelled && <Button onClick={() => setEditing(true)}>Modifier</Button>}
        {e.can_validate && !e.cancelled && <>{!e.rejected_at && !e.paid_cents && <Button onClick={async () => { const c = await confirm({ title: 'Refuser la dépense', danger: true, reason: 'required', confirmLabel: 'Refuser', message: 'Elle ne pourra pas être payée. La personne qui l’a saisie verra votre motif et pourra la corriger.' }); if (c.ok) run(() => api.post(`/expenses/${id}/reject`, { reason: c.reason }), 'Dépense refusée.'); }}>Refuser</Button>}<Button onClick={async () => { try { if (await go((ok) => api.post(`/expenses/${id}/validate`, { confirm: ok }), 'Valider quand même')) { toast('Dépense validée.'); reload(); } } catch (x) { toast(errorText(x), 'bad'); } }}>Valider</Button></>}
        {can('finance.write') && !e.cancelled && <Button variant="danger" onClick={async () => { const c = await confirm({ title: 'Annuler la dépense', message: 'La dépense sera conservée avec le statut « annulée » et exclue des calculs.', reason: 'required', danger: true }); if (c.ok) run(() => api.post(`/expenses/${id}/cancel`, { reason: c.reason }), 'Dépense annulée.'); }}>Annuler la dépense</Button>}
        {can('finance.write') && !e.cancelled && cap > 0 && !blocked && <Button variant="primary" onClick={() => setPay({ payment_date: todayISO(), amount: (cap / 100).toFixed(2).replace('.', ','), account_id: accounts[0]?.id ?? '', method: 'Virement' })}>Enregistrer un paiement</Button>}
      </>}>
      {d.loading ? <Spinner /> : d.error ? <ErrorBox error={d.error} /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2"><Badge status={e.status} />{e.validated_at ? <Badge tone="good">Validée par {e.validated_by_name} le {dtfr(e.validated_at)}</Badge> : e.rejected_at ? <Badge tone="bad">Refusée</Badge> : <Badge tone="neutral">Non validée</Badge>}<Badge tone="neutral">Origine : {e.data_origin}</Badge></div>
          {e.rejected_at && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">Refusée par {e.rejected_by_name} : {e.reject_reason}. Modifiez la dépense pour la soumettre de nouveau.</p>}
          {blocked && !e.rejected_at && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">En attente de validation par une autre personne habilitée. Le paiement sera possible ensuite.</p>}
          {e.issues.length > 0 && <ul className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{e.issues.map((x: string) => <li key={x}>{x}</li>)}</ul>}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
            {[['Saisie par', e.created_by_name ?? '—'], ['Fournisseur', e.third_party_name ?? '—'], ['Catégorie', e.category_name], ['Département', e.department_name ?? '—'], ['Contrat', e.contract_title ?? '—'], ['Catégorie formation', e.youth_category_name ?? '—'], ['Validé (engagement) par', e.approver_name ?? '—'],
              ['Engagé le', dfr(e.commitment_date)], ['Montant engagé', mad(e.committed_cents)], ['Facture du', dfr(e.invoice_date)], ['Montant facturé', mad(e.invoiced_cents)], ['Échéance', dfr(e.due_date)], ['Payé', mad(e.paid_cents)],
              ['Reste à payer', mad(e.remaining_cents)], ['Pièce', e.attachment_id ? <a className="text-brand-700 underline" href={`/api/attachments/${e.attachment_id}`}>Télécharger</a> : '—']].map(([k, v]) => <div key={k as string}><dt className="text-xs text-ink-500">{k}</dt><dd>{v}</dd></div>)}
          </dl>
          {e.notes && <p className="rounded bg-stone-50 p-2 text-sm">{e.notes}</p>}
          <Card title="Paiements (décaissements)" pad={false}>
            <table className="min-w-full text-sm"><thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5 text-left">Date</th><th className="px-3 text-left">Compte</th><th className="px-3 text-left">Mode</th><th className="px-3 text-right">Montant</th><th className="px-3 text-left">Rapprochement</th><th /></tr></thead>
              <tbody className="divide-y divide-stone-100">{e.payments.map((x: any) => (
                <tr key={x.id}><td className="px-3 py-1.5">{dfr(x.payment_date)}</td><td className="px-3">{x.account_name}</td><td className="px-3">{x.method ?? '—'}</td><td className="px-3 text-right tabular-nums">{mad(x.amount_cents)}</td>
                  <td className="px-3">{x.movement_id ? <Badge tone="good">Rapproché</Badge> : <Badge tone="neutral">Non rapproché</Badge>}</td>
                  <td className="px-3 text-right"><DeleteLink entity="expense_payments" id={x.id} onDone={reload} /></td></tr>
              ))}{!e.payments.length && <tr><td colSpan={6} className="px-3 py-4 text-center text-ink-500">Aucun paiement.</td></tr>}</tbody></table>
          </Card>
        </div>
      )}
      {e && <FormModal open={editing} onClose={() => setEditing(false)} title={`Modifier ${e.reference}`} wide fields={fields(refs.cats, refs.tps, refs.deps, refs.contracts, refs.ycats, !!e.validated_at)} initial={e}
        onSubmit={async (p) => { if (!(await guard(p as any, id))) throw new Error('Modification non enregistrée : budget dépassé.'); await api.put(`/expenses/${id}`, p); toast('Dépense modifiée.'); reload(); }} />}
      <Modal open={!!pay} onClose={() => setPay(null)} title="Nouveau paiement" footer={<><Button onClick={() => setPay(null)}>Annuler</Button><Button variant="primary" onClick={async () => {
        const c = Math.round(Number(String(pay.amount).replace(/\s/g, '').replace(',', '.')) * 100);
        if (!c || c <= 0) return toast('Montant invalide.', 'bad');
        try { if (!(await go((ok) => api.post(`/expenses/${id}/payments`, { payment_date: pay.payment_date, amount_cents: c, account_id: Number(pay.account_id), method: pay.method || null, confirm: ok }), 'Payer quand même'))) return; toast('Paiement enregistré.'); setPay(null); reload(); } catch (x) { toast(errorText(x), 'bad'); }
      }}>Enregistrer</Button></>}>
        {pay && <div className="grid grid-cols-2 gap-3">
          <Field label="Date de paiement"><input type="date" className={inputCls} value={pay.payment_date} onChange={(x) => setPay({ ...pay, payment_date: x.target.value })} /></Field>
          <Field label="Montant (MAD)" help={`Reste : ${mad(cap)}`}><input inputMode="decimal" className={inputCls + ' text-right'} value={pay.amount} onChange={(x) => setPay({ ...pay, amount: x.target.value })} /></Field>
          <Field label="Compte"><Select value={pay.account_id} onChange={(v) => setPay({ ...pay, account_id: v })} options={opts(accounts)} /></Field>
          <Field label="Mode"><Select value={pay.method} onChange={(v) => setPay({ ...pay, method: v })} options={['Virement', 'Chèque', 'Espèces', 'Carte', 'Effet', 'Autre'].map((x) => ({ value: x, label: x }))} placeholder="—" /></Field>
        </div>}
      </Modal>
    </Modal>
  );
}
