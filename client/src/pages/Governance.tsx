import { useState } from 'react';
import { api, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { useRef_, opts } from '../lib/refs';
import { Badge, Button, PageHeader, Select, Spinner, Tabs, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { KpiInfo, kpiDisplay } from '../components/Kpi';
import { dfr, label, mad, todayISO } from '../lib/format';

export default function Governance() {
  const [tab, setTab] = useState('actions');
  return (
    <>
      <PageHeader title="Organisation et gouvernance" subtitle="Décisions du comité directeur, responsabilités et suivi d'exécution. Les règles et objectifs sont définis par le club." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'actions', label: 'Actions du comité' }, { value: 'kpi', label: 'Indicateurs' }, { value: 'rapports', label: 'Rapports attendus' }, { value: 'controles', label: "Contrôles d'achats" }]} />
      {tab === 'actions' && <Actions />}{tab === 'kpi' && <GovKpis />}{tab === 'rapports' && <Obligations />}{tab === 'controles' && <Controls />}
    </>
  );
}

function Actions() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/actions'), []); const users = useRef_('/users');
  const [edit, setEdit] = useState<any>(null); const [filter, setFilter] = useState('');
  const rows = (list.data ?? []).filter((a: any) => (filter === 'late' ? a.late : filter === 'corrective' ? a.is_corrective : filter ? a.status === filter : true));
  const fields: FieldSpec[] = [
    { name: 'title', label: 'Intitulé', required: true }, { name: 'strategic_objective', label: 'Objectif stratégique' },
    { name: 'responsible', label: 'Responsable', required: true, half: true }, { name: 'responsible_user_id', label: 'Utilisateur responsable (facultatif)', type: 'select', options: opts(users, 'full_name'), half: true },
    { name: 'decision_date', label: 'Date de décision', type: 'date', required: true, half: true }, { name: 'due_date', label: 'Échéance', type: 'date', required: true, half: true },
    { name: 'budget_cents', label: 'Budget associé', type: 'money', half: true },
    { name: 'status', label: 'Statut', type: 'select', required: true, half: true, options: ['planifiee', 'en_cours', 'realisee', 'abandonnee'].map((s) => ({ value: s, label: label(s) })) },
    { name: 'completed_at', label: 'Réalisée le', type: 'date', half: true, showIf: (v) => v.status === 'realisee' }, { name: 'is_corrective', label: 'Action corrective', type: 'checkbox', half: true },
    { name: 'expected_result', label: 'Résultat attendu', type: 'textarea' }, { name: 'actual_result', label: 'Résultat constaté', type: 'textarea' },
    { name: 'comment', label: 'Commentaire', type: 'textarea' }, { name: 'next_action', label: 'Action suivante' }, { name: 'attachment_id', label: 'Justificatif', type: 'file' },
  ];
  return (
    <>
      {list.loading && !list.data ? <Spinner /> : (
        <DataTable deletable={{ entity: 'actions', onDone: list.reload }} rows={rows} onRowClick={can('governance.write') ? setEdit : undefined}
          toolbar={<><Select className="w-52" value={filter} onChange={setFilter} placeholder="Toutes les actions" options={[{ value: 'late', label: 'En retard' }, { value: 'corrective', label: 'Actions correctives' }, ...['planifiee', 'en_cours', 'realisee', 'abandonnee'].map((s) => ({ value: s, label: label(s) }))]} />
            {can('governance.write') && <Button variant="primary" onClick={() => setEdit({ decision_date: todayISO(), status: 'planifiee' })}>Nouvelle action</Button>}</>}
          columns={[
            { key: 'title', label: 'Action', render: (r) => <span>{r.is_corrective && <Badge tone="info">Corrective</Badge>} {r.source_item_id && <Badge tone="neutral">Issue d’un compte rendu</Badge>} {r.title}</span> }, { key: 'strategic_objective', label: 'Objectif', hideOnMobile: true },
            { key: 'responsible', label: 'Responsable' }, { key: 'decision_date', label: 'Décidée le', render: (r) => dfr(r.decision_date), hideOnMobile: true },
            { key: 'due_date', label: 'Échéance', render: (r) => <span className={cx(r.late && 'font-medium text-red-700')}>{dfr(r.due_date)}{r.late ? ' (retard)' : ''}</span> },
            { key: 'budget_cents', label: 'Budget', align: 'right', render: (r) => mad(r.budget_cents), hideOnMobile: true },
            { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} /> }, { key: 'completed_at', label: 'Réalisée le', render: (r) => dfr(r.completed_at), hideOnMobile: true },
          ]} />
      )}
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? "Modifier l'action" : 'Nouvelle action'} fields={fields} initial={edit} wide
        onSubmit={async (p) => { if (edit.id) await api.put(`/actions/${edit.id}`, p); else await api.post('/actions', p); toast('Action enregistrée.'); list.reload(); }} />
    </>
  );
}

function GovKpis() {
  const { seasonId, month } = useApp();
  const k = useLoad(() => (seasonId ? api.get('/kpis' + qs({ season_id: seasonId, month })) : Promise.resolve(null)), [seasonId, month]);
  if (k.loading || !k.data) return <Spinner />;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
      {k.data.items.filter((i: any) => i.definition.family === 'gouvernance').map((it: any) => (
        <div key={it.definition.code} className="rounded-lg border border-stone-200 bg-white p-3.5">
          <div className="flex justify-between gap-2"><span className="text-xs font-medium text-ink-500">{it.definition.name}</span><KpiInfo item={it} /></div>
          <div className={cx('mt-1 text-xl font-semibold tabular-nums', it.cumul.status !== 'ok' && 'text-sm text-amber-700')}>{kpiDisplay(it, 'cumul')}</div>
          <div className="text-[11px] text-ink-500">{it.target ? `Objectif approuvé : ${it.target.value} %` : 'Aucun objectif approuvé'}</div>
          {it.cumul.reason && <div className="mt-1 text-[11px] text-amber-800">{it.cumul.reason}</div>}
          {it.cumul.numerator != null && <div className="mt-1 text-[11px] text-ink-500">{it.cumul.numerator} / {it.cumul.denominator}</div>}
        </div>
      ))}
    </div>
  );
}

function Obligations() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/report-obligations'), []); const [edit, setEdit] = useState<any>(null);
  const today = todayISO();
  return (
    <>
      <DataTable deletable={{ entity: 'report_obligations', onDone: list.reload }} rows={list.data ?? []} onRowClick={can('governance.write') ? setEdit : undefined} toolbar={can('governance.write') && <Button variant="primary" onClick={() => setEdit({})}>Nouveau rapport attendu</Button>}
        columns={[{ key: 'title', label: 'Rapport' }, { key: 'recipient', label: 'Destinataire' }, { key: 'due_date', label: 'Attendu le', render: (r) => dfr(r.due_date) }, { key: 'submitted_on', label: 'Transmis le', render: (r) => dfr(r.submitted_on) },
          { key: 's', label: 'Statut', render: (r) => (r.submitted_on ? (r.submitted_on <= r.due_date ? <Badge tone="good">À temps</Badge> : <Badge tone="warn">En retard</Badge>) : r.due_date < today ? <Badge tone="bad">Non transmis</Badge> : <Badge tone="neutral">À venir</Badge>) }]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title="Rapport attendu" initial={edit} fields={[{ name: 'title', label: 'Intitulé', required: true }, { name: 'recipient', label: 'Destinataire' }, { name: 'due_date', label: 'Date attendue', type: 'date', required: true, half: true }, { name: 'submitted_on', label: 'Date de transmission', type: 'date', half: true }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
        onSubmit={async (p) => { if (edit.id) await api.put(`/report-obligations/${edit.id}`, p); else await api.post('/report-obligations', p); toast('Enregistré.'); list.reload(); }} />
    </>
  );
}

function Controls() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/purchase-controls'), []); const exp = useLoad(() => api.get('/expenses'), []);
  const [edit, setEdit] = useState<any>(null);
  return (
    <>
      <DataTable deletable={{ entity: 'purchase_controls', onDone: list.reload }} rows={list.data ?? []} onRowClick={can('governance.write') ? setEdit : undefined} toolbar={can('governance.write') && <Button variant="primary" onClick={() => setEdit({ control_date: todayISO(), compliant: true })}>Nouveau contrôle</Button>}
        columns={[{ key: 'control_date', label: 'Date', render: (r) => dfr(r.control_date) }, { key: 'expense_reference', label: 'Dépense contrôlée' }, { key: 'compliant', label: 'Résultat', render: (r) => <Badge tone={r.compliant ? 'good' : 'bad'}>{r.compliant ? 'Conforme' : 'Non conforme'}</Badge> }, { key: 'findings', label: 'Constats' }, { key: 'controller', label: 'Contrôleur' }]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title="Contrôle d'achat" initial={edit} fields={[
        { name: 'expense_id', label: 'Dépense', type: 'select', options: (exp.data ?? []).map((e: any) => ({ value: e.id, label: `${e.reference} · ${e.third_party_name ?? ''} · ${mad(e.committed_cents)}` })) },
        { name: 'control_date', label: 'Date du contrôle', type: 'date', required: true, half: true }, { name: 'compliant', label: 'Achat conforme à la procédure', type: 'checkbox', half: true },
        { name: 'controller', label: 'Contrôleur' }, { name: 'findings', label: 'Constats', type: 'textarea' }]}
        onSubmit={async (p) => { if (edit.id) await api.put(`/purchase-controls/${edit.id}`, p); else await api.post('/purchase-controls', p); toast('Contrôle enregistré.'); list.reload(); }} />
    </>
  );
}
