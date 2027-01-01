import { useState } from 'react';
import { api, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { DeleteLink } from '../lib/deletion';
import { useRef_, opts, invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Modal, PageHeader, Select, Field, Spinner, Stat } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { dfr, mad, todayISO, label } from '../lib/format';

const TYPES = [['sponsoring', 'Sponsoring'], ['joueur', 'Joueur'], ['staff', 'Staff'], ['fournisseur', 'Fournisseur'], ['subvention', 'Subvention / convention'], ['autre', 'Autre']].map(([value, l]) => ({ value, label: l }));

export default function Contracts() {
  const { can } = useApp(); const toast = useToast();
  const [type, setType] = useState('');
  const list = useLoad(() => api.get('/contracts' + qs({ type })), [type]);
  const tps = useRef_('/third-parties');
  const [edit, setEdit] = useState<any>(null); const [view, setView] = useState<any>(null);
  const today = todayISO();
  const in60 = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
  const rows = (list.data ?? []).map((c: any) => ({ ...c, remaining: c.total_cents - c.settled_cents, soon: (c.end_date && c.end_date >= today && c.end_date <= in60) || (c.renewal_date && c.renewal_date >= today && c.renewal_date <= in60) }));
  const fields: FieldSpec[] = [
    { name: 'title', label: 'Intitulé', required: true }, { name: 'type', label: 'Type', type: 'select', required: true, options: TYPES, half: true },
    { name: 'direction', label: 'Sens', type: 'select', required: true, half: true, options: [{ value: 'recette', label: 'Recette pour le club' }, { value: 'depense', label: 'Dépense pour le club' }] },
    { name: 'third_party_id', label: 'Tiers', type: 'select', options: opts(tps), half: true },
    { name: 'status', label: 'Statut', type: 'select', half: true, options: ['en_negociation', 'actif', 'termine', 'resilie'].map((s) => ({ value: s, label: label(s) })) },
    { name: 'start_date', label: 'Début', type: 'date', required: true, half: true }, { name: 'end_date', label: 'Fin', type: 'date', half: true },
    { name: 'renewal_date', label: 'Date de renouvellement / préavis', type: 'date', half: true }, { name: 'signed_on', label: 'Signé le', type: 'date', half: true },
    { name: 'total_cents', label: 'Montant contractuel total', type: 'money', required: true, half: true }, { name: 'attachment_id', label: 'Contrat signé (PDF)', type: 'file', half: true },
    { name: 'notes', label: 'Notes / échéancier', type: 'textarea' },
  ];
  return (
    <>
      <PageHeader title="Contrats et engagements" subtitle="Montants payés et restant dus calculés à partir des recettes et dépenses rattachées à chaque contrat."
        actions={can('contracts.write') && <Button variant="primary" onClick={() => setEdit({ status: 'actif', start_date: todayISO(), direction: 'recette' })}>Nouveau contrat</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Engagements de recettes" value={mad(rows.filter((r) => r.direction === 'recette' && r.status === 'actif').reduce((s, r) => s + r.total_cents, 0), { compact: true })} />
        <Stat label="Engagements de dépenses" value={mad(rows.filter((r) => r.direction === 'depense' && r.status === 'actif').reduce((s, r) => s + r.total_cents, 0), { compact: true })} />
        <Stat label="Restant dû (actifs)" value={mad(rows.filter((r) => r.status === 'actif').reduce((s, r) => s + Math.max(0, r.remaining), 0), { compact: true })} />
        <Stat label="Échéances sous 60 jours" value={rows.filter((r) => r.soon).length} />
      </div>
      {list.loading && !list.data ? <Spinner /> : (
        <DataTable deletable={{ entity: 'contracts', onDone: list.reload }} rows={rows} onRowClick={setView}
          toolbar={<Field label="Type"><Select value={type} onChange={setType} options={TYPES} placeholder="Tous" /></Field>}
          columns={[
            { key: 'title', label: 'Contrat' }, { key: 'type', label: 'Type', render: (r) => TYPES.find((t) => t.value === r.type)?.label },
            { key: 'third_party_name', label: 'Tiers', hideOnMobile: true }, { key: 'direction', label: 'Sens', render: (r) => <Badge tone={r.direction === 'recette' ? 'good' : 'info'}>{r.direction === 'recette' ? 'Recette' : 'Dépense'}</Badge> },
            { key: 'start_date', label: 'Début', render: (r) => dfr(r.start_date), hideOnMobile: true },
            { key: 'end_date', label: 'Fin / renouvellement', render: (r) => <span className={r.soon ? 'font-medium text-amber-700' : ''}>{dfr(r.end_date)}{r.renewal_date ? ` · ${dfr(r.renewal_date)}` : ''}</span> },
            { key: 'total_cents', label: 'Montant', align: 'right', render: (r) => mad(r.total_cents) },
            { key: 'settled_cents', label: 'Réglé', align: 'right', render: (r) => mad(r.settled_cents) },
            { key: 'remaining', label: 'Restant', align: 'right', render: (r) => mad(r.remaining) },
            { key: 'next_due', label: 'Prochaine échéance', render: (r) => <span className={r.next_due && r.next_due < today ? 'text-red-700' : ''}>{dfr(r.next_due)}</span>, hideOnMobile: true },
            { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} /> },
          ]} />
      )}
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier le contrat' : 'Nouveau contrat'} fields={fields} initial={edit} wide
        onSubmit={async (p) => { if (edit.id) await api.put(`/contracts/${edit.id}`, p); else await api.post('/contracts', p); toast('Contrat enregistré.'); invalidateRefs('/contracts'); list.reload(); }} />
      {view && <ContractView c={view} onClose={() => setView(null)} onEdit={() => { setEdit(view); setView(null); }} onDeleted={() => { setView(null); list.reload(); }} />}
    </>
  );
}

function ContractView({ c, onClose, onEdit, onDeleted }: { c: any; onClose: () => void; onEdit: () => void; onDeleted: () => void }) {
  const { can } = useApp();
  const ops = useLoad(() => api.get((c.direction === 'recette' ? '/revenues' : '/expenses') + qs({ contract_id: c.id })), [c.id]);
  return (
    <Modal open onClose={onClose} title={c.title} wide footer={can('contracts.write') && <><span className="mr-auto"><DeleteLink entity="contracts" id={c.id} label="Supprimer le contrat" className="text-sm text-red-700 hover:underline" onDone={onDeleted} /></span><Button onClick={onEdit}>Modifier</Button></>}>
      <dl className="mb-4 grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
        {[['Tiers', c.third_party_name ?? '—'], ['Période', `${dfr(c.start_date)} → ${dfr(c.end_date)}`], ['Renouvellement', dfr(c.renewal_date)], ['Statut', label(c.status)],
          ['Montant contractuel', mad(c.total_cents)], ['Réglé', mad(c.settled_cents)], ['Restant dû', mad(c.remaining)], ['Pièce', c.attachment_id ? <a className="text-brand-700 underline" href={`/api/attachments/${c.attachment_id}`}>Télécharger</a> : '—']]
          .map(([k, v]) => <div key={k as string}><dt className="text-xs text-ink-500">{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {c.notes && <p className="mb-3 rounded bg-stone-50 p-2 text-sm">{c.notes}</p>}
      <Card title="Échéances et opérations rattachées" pad={false}>
        {ops.loading ? <Spinner /> : <table className="min-w-full text-sm"><thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5 text-left">Réf.</th><th className="px-3 text-left">Échéance</th><th className="px-3 text-right">Montant</th><th className="px-3 text-right">Réglé</th><th className="px-3 text-left">Statut</th></tr></thead>
          <tbody className="divide-y divide-stone-100">{(ops.data ?? []).map((o: any) => (
            <tr key={o.id}><td className="px-3 py-1.5">{o.reference}</td><td className="px-3">{dfr(o.due_date)}</td><td className="px-3 text-right tabular-nums">{mad(o.due_cents ?? o.invoiced_cents ?? o.planned_cents ?? o.committed_cents)}</td>
              <td className="px-3 text-right tabular-nums">{mad(o.received_cents ?? o.paid_cents)}</td><td className="px-3"><Badge status={o.status} /></td></tr>
          ))}{!ops.data?.length && <tr><td colSpan={5} className="px-3 py-4 text-center text-ink-500">Aucune opération rattachée. Rattachez les recettes ou dépenses à ce contrat lors de leur saisie.</td></tr>}</tbody></table>}
      </Card>
    </Modal>
  );
}
