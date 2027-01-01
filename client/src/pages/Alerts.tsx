import { useState } from 'react';
import { api, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { DeleteLink } from '../lib/deletion';
import { useRef_, opts } from '../lib/refs';
import { Badge, Button, Field, Modal, PageHeader, Select, Spinner, Tabs, inputCls } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { dfr, dtfr, label, todayISO } from '../lib/format';

const RULE_TYPES: Record<string, { label: string; threshold?: string; days?: string; kpi?: boolean; comparator?: boolean }> = {
  tresorerie_min: { label: 'Trésorerie sous un seuil', threshold: 'Seuil (MAD)', comparator: true },
  depassement_budget: { label: 'Dépassement du budget (par catégorie, cumul)', threshold: 'Tolérance (%)' },
  creance_echue: { label: 'Créance arrivée à échéance', threshold: 'Montant minimal (MAD, facultatif)', days: 'Jours de retard avant alerte' },
  dette_echue: { label: 'Dette échue non réglée', threshold: 'Montant minimal (MAD, facultatif)', days: 'Jours de retard avant alerte' },
  contrat_echeance: { label: 'Contrat arrivant à échéance', days: 'Horizon (jours)' },
  ecart_prevision: { label: 'Écart défavorable important sur un KPI', threshold: 'Écart relatif maximal (points ou %)', kpi: true },
  kpi_seuil: { label: 'KPI franchissant un seuil', threshold: 'Seuil (unité du KPI)', kpi: true, comparator: true },
  rapport_retard: { label: 'Rapport en retard', days: 'Délai après fin de mois pour le rapport mensuel (jours)' },
  action_retard: { label: 'Action corrective / du comité non exécutée', days: 'Jours de retard toléré' },
};

export default function Alerts() {
  const [tab, setTab] = useState('alertes');
  return (
    <>
      <PageHeader title="Alertes et actions correctives" subtitle="Seuils définis par le club. Une donnée manquante ne déclenche jamais d'alerte." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'alertes', label: 'Alertes' }, { value: 'regles', label: 'Règles de déclenchement' }]} />
      {tab === 'alertes' ? <AlertList /> : <Rules />}
    </>
  );
}

function AlertList() {
  const toast = useToast();
  const [status, setStatus] = useState('');
  const list = useLoad(() => api.get('/alerts' + qs({ status })), [status]);
  const [open, setOpen] = useState<any>(null);
  return (
    <>
      <DataTable deletable={{ entity: 'alerts', onDone: list.reload }} rows={list.data ?? []} onRowClick={setOpen}
        toolbar={<>
          <Field label="Statut"><Select value={status} onChange={setStatus} options={['ouverte', 'en_cours', 'resolue', 'ignoree'].map((s) => ({ value: s, label: label(s) }))} placeholder="Tous" /></Field>
          <Button className="mb-0.5" onClick={async () => { try { const r = await api.post('/alerts/run'); toast(`${r.rules} règle(s) évaluée(s) : ${r.created} nouvelle(s) alerte(s), ${r.resolved} résolue(s) automatiquement.`, 'info'); list.reload(); } catch (e) { toast(errorText(e), 'bad'); } }}>Évaluer maintenant</Button>
        </>}
        columns={[
          { key: 'priority', label: 'Priorité', render: (r) => <Badge status={r.priority} />, sortValue: (r) => ({ haute: 0, moyenne: 1, basse: 2 } as any)[r.priority] },
          { key: 'reason', label: 'Motif' }, { key: 'kpi_code', label: 'KPI', hideOnMobile: true },
          { key: 'detected_at', label: 'Détectée', render: (r) => dtfr(r.detected_at), hideOnMobile: true },
          { key: 'responsible_name', label: 'Responsable', hideOnMobile: true }, { key: 'due_date', label: 'Échéance', render: (r) => dfr(r.due_date) },
          { key: 'action', label: 'Action', hideOnMobile: true }, { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} /> },
        ]} />
      {open && <AlertDetail a={open} onClose={() => setOpen(null)} onChanged={() => { list.reload(); }} />}
    </>
  );
}

function AlertDetail({ a, onClose, onChanged }: { a: any; onClose: () => void; onChanged: () => void }) {
  const { can } = useApp(); const toast = useToast();
  const users = useRef_('/users');
  const hist = useLoad(() => api.get(`/alerts/${a.id}/history`), [a.id]);
  const [v, setV] = useState({ status: a.status, action: a.action ?? '', responsible_user_id: a.responsible_user_id ?? '', due_date: a.due_date ?? '', comment: '' });
  const [corr, setCorr] = useState(false);
  const save = async () => {
    try { await api.put(`/alerts/${a.id}`, { ...v, responsible_user_id: v.responsible_user_id ? Number(v.responsible_user_id) : null, due_date: v.due_date || null, action: v.action || null, comment: v.comment || null }); toast('Alerte mise à jour.'); onChanged(); onClose(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  const fields: FieldSpec[] = [{ name: 'title', label: "Intitulé de l'action corrective", required: true }, { name: 'responsible', label: 'Responsable', required: true, half: true },
    { name: 'responsible_user_id', label: 'Utilisateur responsable', type: 'select', options: opts(users, 'full_name'), half: true }, { name: 'due_date', label: 'Échéance', type: 'date', required: true, half: true },
    { name: 'expected_result', label: 'Résultat attendu', type: 'textarea' }];
  return (
    <Modal open onClose={onClose} title="Alerte" wide footer={can('alerts.manage') && <>
      <span className="mr-auto"><DeleteLink entity="alerts" id={a.id} label="Supprimer l’alerte" className="text-sm text-red-700 hover:underline" onDone={() => { onChanged(); onClose(); }} /></span>
      {can('governance.write') && <Button onClick={() => setCorr(true)}>Créer une action corrective</Button>}
      <Button variant="primary" onClick={save}>Enregistrer</Button></>}>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap gap-2"><Badge status={a.priority} /><Badge status={a.status} />{a.kpi_code && <Badge tone="neutral">KPI {a.kpi_code}</Badge>}<span className="text-xs text-ink-500">Règle : {a.rule_label ?? '—'} · détectée le {dtfr(a.detected_at)}</span></div>
        <p className="rounded-md bg-stone-50 p-3">{a.reason}</p>
        {can('alerts.manage') && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Statut de résolution"><Select value={v.status} onChange={(x) => setV({ ...v, status: x })} options={['ouverte', 'en_cours', 'resolue', 'ignoree'].map((s) => ({ value: s, label: label(s) }))} /></Field>
            <Field label="Responsable"><Select value={v.responsible_user_id} onChange={(x) => setV({ ...v, responsible_user_id: x })} options={opts(users, 'full_name')} placeholder="—" /></Field>
            <Field label="Échéance"><input type="date" className={inputCls} value={v.due_date} onChange={(e) => setV({ ...v, due_date: e.target.value })} /></Field>
            <Field label="Action recommandée ou décidée"><input className={inputCls} value={v.action} onChange={(e) => setV({ ...v, action: e.target.value })} /></Field>
            <Field label="Commentaire (obligatoire pour un classement sans suite)" className="sm:col-span-2"><textarea className={inputCls} rows={2} value={v.comment} onChange={(e) => setV({ ...v, comment: e.target.value })} /></Field>
          </div>
        )}
        <div>
          <div className="mb-1 text-xs font-semibold text-ink-600">Historique des changements</div>
          {hist.loading ? <Spinner /> : <ul className="space-y-1 text-xs">{(hist.data ?? []).map((h: any) => <li key={h.id} className="rounded border border-stone-100 px-2 py-1"><span className="text-ink-500">{dtfr(h.at)} · {h.user_name ?? 'système'}</span> — {Object.entries(h.change).map(([k, val]: any) => `${k} : ${typeof val === 'object' ? `${val?.avant ?? '—'} → ${val?.apres ?? '—'}` : val}`).join(' ; ')}</li>)}</ul>}
        </div>
      </div>
      <FormModal open={corr} onClose={() => setCorr(false)} title="Action corrective" fields={fields} initial={{ title: a.action ?? '', due_date: a.due_date ?? todayISO() }}
        onSubmit={async (p) => { await api.post(`/alerts/${a.id}/action`, p); toast('Action corrective créée et rattachée à l\'alerte.'); onChanged(); onClose(); }} />
    </Modal>
  );
}

function Rules() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/alert-rules'), []);
  const users = useRef_('/users');
  const [edit, setEdit] = useState<any>(null);
  const [type, setType] = useState('tresorerie_min');
  const t = RULE_TYPES[edit?.type ?? type] ?? {};
  const KPIS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'S1', 'S2', 'S3', 'S4', 'Y1', 'Y2', 'Y3', 'G1', 'G2', 'G3', 'G4', 'G5'];
  const fields: FieldSpec[] = [
    { name: 'type', label: 'Type de règle', type: 'select', required: true, options: Object.entries(RULE_TYPES).map(([value, x]) => ({ value, label: x.label })) },
    { name: 'label', label: 'Libellé', required: true },
    { name: 'kpi_code', label: 'KPI surveillé', type: 'select', options: KPIS.map((k) => ({ value: k, label: k })), half: true, showIf: (v) => !!RULE_TYPES[v.type]?.kpi },
    { name: 'comparator', label: 'Comparaison', type: 'select', half: true, options: ['<', '<=', '>', '>='].map((c) => ({ value: c, label: c })), showIf: (v) => !!RULE_TYPES[v.type]?.comparator },
    { name: 'threshold', label: 'Seuil', type: 'number', half: true, help: 'Défini par le club — aucune valeur universelle', showIf: (v) => !!RULE_TYPES[v.type]?.threshold },
    { name: 'days', label: 'Jours', type: 'number', half: true, showIf: (v) => !!RULE_TYPES[v.type]?.days },
    { name: 'priority', label: 'Priorité', type: 'select', required: true, half: true, options: ['haute', 'moyenne', 'basse'].map((p) => ({ value: p, label: label(p) })) },
    { name: 'responsible_user_id', label: 'Responsable', type: 'select', half: true, options: opts(users, 'full_name') },
    { name: 'active', label: 'Règle active', type: 'checkbox' },
  ];
  return (
    <>
      {can('alerts.rules') && <Button variant="primary" className="mb-3" onClick={() => setEdit({ type, priority: 'moyenne', active: true, comparator: '<' })}>Nouvelle règle</Button>}
      {list.loading ? <Spinner /> : <DataTable deletable={{ entity: 'alert_rules', onDone: list.reload }} rows={list.data ?? []} searchable={false} onRowClick={can('alerts.rules') ? (r) => { setType(r.type); setEdit(r); } : undefined} columns={[
        { key: 'label', label: 'Règle' }, { key: 'type', label: 'Type', render: (r) => RULE_TYPES[r.type]?.label },
        { key: 'param', label: 'Paramètres', render: (r) => [r.kpi_code && `KPI ${r.kpi_code}`, r.threshold != null && `${r.comparator ?? ''} ${r.threshold}`, r.days != null && `${r.days} j`].filter(Boolean).join(' · ') || '—' },
        { key: 'priority', label: 'Priorité', render: (r) => <Badge status={r.priority} /> }, { key: 'responsible_name', label: 'Responsable' },
        { key: 'active', label: 'État', render: (r) => <Badge tone={r.active ? 'good' : 'neutral'}>{r.active ? 'Active' : 'Inactive'}</Badge> },
      ]} />}
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier la règle' : 'Nouvelle règle'} fields={fields.map((f) => (f.name === 'threshold' ? { ...f, label: t.threshold ?? 'Seuil' } : f.name === 'days' ? { ...f, label: t.days ?? 'Jours' } : f))} initial={edit}
        onSubmit={async (p) => { if (edit.id) await api.put(`/alert-rules/${edit.id}`, p); else await api.post('/alert-rules', p); toast('Règle enregistrée.'); list.reload(); }} />
    </>
  );
}
