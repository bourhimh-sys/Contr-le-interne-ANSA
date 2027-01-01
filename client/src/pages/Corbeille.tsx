import { useState } from 'react';
import { api, errorText } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { Badge, Button, ErrorBox, PageHeader, Select, Spinner, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { dtfr } from '../lib/format';

const TYPES: Record<string, string> = {
  players: 'Joueur', matches: 'Match', competitions: 'Compétition', teams: 'Équipe', availability: 'Indisponibilité', match_sheet_imports: 'Import de feuille de match',
  training_sessions: 'Séance', youth_categories: 'Catégorie de jeunes', evaluations: 'Évaluation', player_moves: 'Mouvement de joueur',
  expenses: 'Dépense', revenues: 'Recette', expense_payments: 'Paiement', revenue_receipts: 'Encaissement', bank_movements: 'Mouvement bancaire', bank_accounts: 'Compte',
  budgets: 'Budget', contracts: 'Contrat', third_parties: 'Tiers', import_batches: 'Import de fichier', category_mappings: 'Correspondance de catégorie',
  seasons: 'Saison', departments: 'Service', categories: 'Catégorie', kpi_targets: 'Objectif d’indicateur', alert_rules: 'Règle d’alerte', alerts: 'Alerte', reports: 'Rapport',
  actions: 'Action', report_obligations: 'Obligation de rapport', purchase_controls: 'Contrôle d’achat', meeting_documents: 'Document archivé', meeting_items: 'Élément de compte rendu',
};

export default function Corbeille() {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const list = useLoad(() => api.get('/corbeille'), []);
  const [type, setType] = useState(''); const [state, setState] = useState('present');
  const rows = (list.data ?? []).filter((r: any) => (!type || r.entity === type) && (state === 'all' || (state === 'present' ? !r.restored_at : !!r.restored_at)));
  const restore = async (r: any) => {
    if (!(await confirm({ title: 'Restaurer', message: <>« {r.label} » sera remis à l’identique{r.summary?.length ? <>, avec : {r.summary.map((s: any) => `${s.count} ${s.name}`).join(', ')}</> : ''}.</>, confirmLabel: 'Restaurer' })).ok) return;
    try { await api.post(`/corbeille/${r.id}/restore`); toast('Restauré.'); list.reload(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  const purge = async (r: any) => {
    if (!(await confirm({ title: 'Supprimer définitivement', danger: true, confirmLabel: 'Supprimer définitivement', message: <>« {r.label} » ne pourra plus être restauré. Les fichiers joints (PDF…) qui ne servent plus ailleurs seront effacés.</> })).ok) return;
    try { await api.del(`/corbeille/${r.id}`); toast('Supprimé définitivement.'); list.reload(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  const types = [...new Set((list.data ?? []).map((r: any) => r.entity))] as string[];
  return (
    <>
      <PageHeader title="Corbeille" subtitle="Tout ce qui a été supprimé dans l’application, avec ce qui a été supprimé en même temps. Un élément peut être restauré à l’identique tant qu’il n’a pas été supprimé définitivement." />
      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {list.loading ? <Spinner /> : (
        <DataTable rows={rows} initialSort={{ key: 'deleted_at', dir: -1 }} empty="La corbeille est vide."
          toolbar={<>
            <div className="w-56"><Select value={type} onChange={setType} placeholder="Tous les types" options={types.map((t) => ({ value: t, label: TYPES[t] ?? t }))} /></div>
            <div className="w-48"><Select value={state} onChange={setState} options={[{ value: 'present', label: 'À restaurer' }, { value: 'restored', label: 'Déjà restaurés' }, { value: 'all', label: 'Tout' }]} /></div>
          </>}
          columns={[
            { key: 'deleted_at', label: 'Supprimé le', render: (r) => dtfr(r.deleted_at) },
            { key: 'entity', label: 'Type', render: (r) => TYPES[r.entity] ?? r.entity, searchValue: (r) => TYPES[r.entity] ?? r.entity },
            { key: 'label', label: 'Élément', render: (r) => <span><span className="font-medium">{r.label}</span>{r.summary?.length > 0 && <span className="block text-[11px] text-ink-500">avec {r.summary.map((s: any) => `${s.count} ${s.name}`).join(', ')}</span>}</span> },
            { key: 'deleted_by_name', label: 'Par' },
            { key: 'reason', label: 'Motif', hideOnMobile: true },
            { key: 'restored_at', label: 'État', render: (r) => (r.restored_at ? <Badge tone="good">Restauré le {dtfr(r.restored_at)}</Badge> : <Badge tone="neutral">Dans la corbeille</Badge>) },
            { key: 'x', label: '', className: 'whitespace-nowrap', render: (r) => <span className="flex justify-end gap-3">
              {!r.restored_at && <Button size="sm" onClick={() => restore(r)}>Restaurer</Button>}
              {can('settings.manage') && <button className="text-xs text-red-700 hover:underline" onClick={() => purge(r)}>{r.restored_at ? 'Retirer' : 'Supprimer définitivement'}</button>}
            </span> },
          ]} />
      )}
    </>
  );
}
