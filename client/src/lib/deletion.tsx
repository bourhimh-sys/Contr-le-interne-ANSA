// Suppression de n'importe quelle saisie : l'impact est demandé au serveur et affiché avant confirmation.
// Tout ce qui est supprimé part dans la corbeille (Administration > Corbeille) et peut être restauré.
import { api, errorText } from './api';
import { useApp, useToast } from './hooks';
import { useConfirm } from '../components/ui';

// Droits nécessaires (miroir de server/src/lib/deletion.ts ; le serveur reste seul juge)
export const DELETE_PERMS: Record<string, string[]> = {
  players: ['sport.write', 'youth.write'], matches: ['sport.write'], competitions: ['sport.write'], teams: ['sport.write'], availability: ['sport.write'],
  match_sheet_imports: ['sport.write'], training_sessions: ['youth.write'], youth_categories: ['youth.write'], evaluations: ['youth.write'], player_moves: ['youth.write'],
  expenses: ['finance.write'], revenues: ['finance.write'], expense_payments: ['finance.write'], revenue_receipts: ['finance.write'],
  bank_movements: ['treasury.write'], bank_accounts: ['treasury.write'], budgets: ['budget.write'], contracts: ['contracts.write'], third_parties: ['finance.write'],
  import_batches: ['import.run'], category_mappings: ['import.run'], seasons: ['settings.manage'], departments: ['settings.manage'], categories: ['settings.manage'],
  kpi_targets: ['kpi.target.approve', 'kpi.target.propose'], alert_rules: ['alerts.rules'], alerts: ['alerts.manage'], reports: ['reports.generate'],
  actions: ['governance.write', 'risk.write'], risks: ['risk.validate'], risk_incidents: ['risk.validate'], kri_definitions: ['settings.manage'], risk_categories: ['settings.manage'], report_obligations: ['governance.write'], purchase_controls: ['governance.write'], meeting_documents: ['archives.edit'], meeting_items: ['archives.edit'],
};

export function useDelete() {
  const { can } = useApp(); const confirm = useConfirm(); const toast = useToast();
  const allowed = (entity: string) => (DELETE_PERMS[entity] ?? []).some((p) => can(p));
  const del = async (entity: string, id: number): Promise<boolean> => {
    let imp: any;
    try { imp = await api.get(`/deletion/${entity}/${id}`); } catch (e) { toast(errorText(e), 'bad'); return false; }
    if (!imp.allowed) {
      await confirm({ title: 'Suppression impossible', confirmLabel: 'Compris', message: <div className="space-y-2">
        <p className="font-medium">{imp.label}</p><p>{imp.message}</p>
        {imp.blockers.length > 0 && <ul className="list-disc pl-5 text-sm">{imp.blockers.map((b: any) => <li key={b.table}>{b.count} {b.name}{b.examples.length ? ` : ${b.examples.join(' ; ')}${b.count > b.examples.length ? '…' : ''}` : ''}</li>)}</ul>}
      </div> });
      return false;
    }
    const c = await confirm({
      title: 'Supprimer', danger: true, confirmLabel: 'Supprimer', reason: imp.requires_reason ? 'required' : true,
      reasonLabel: imp.requires_reason ? 'Motif (obligatoire : opération validée ou approuvée)' : 'Motif (facultatif)',
      message: <div className="space-y-2">
        <p className="font-medium">{imp.label}</p>
        {imp.with.length > 0 ? <><p>Seront supprimés avec :</p><ul className="list-disc pl-5 text-sm">{imp.with.map((w: any) => <li key={w.table}>{w.count} {w.name}</li>)}</ul></> : <p className="text-sm text-ink-500">Aucun autre élément n’est rattaché.</p>}
        {imp.relinks.length > 0 && <p className="text-sm">Lien retiré sur : {imp.relinks.map((r: any) => `${r.count} ${r.name}`).join(', ')} (ces éléments sont conservés).</p>}
        <p className="rounded bg-stone-50 px-2 py-1 text-xs text-ink-500">Récupérable depuis Administration &gt; Corbeille. L’opération est inscrite au journal d’audit.</p>
      </div>,
    });
    if (!c.ok) return false;
    try { await api.del(`/deletion/${entity}/${id}`, { reason: c.reason }); toast('Supprimé. Récupérable depuis la corbeille.'); return true; }
    catch (e) { toast(errorText(e), 'bad'); return false; }
  };
  return { del, allowed };
}

/** Lien « Supprimer » à placer dans une ligne de tableau ou une fiche. */
export function DeleteLink({ entity, id, onDone, label = 'Supprimer', className }: { entity: string; id: number; onDone: () => void; label?: string; className?: string }) {
  const { del, allowed } = useDelete();
  if (!allowed(entity)) return null;
  return <button type="button" className={className ?? 'text-xs text-red-700 hover:underline'} onClick={async (e) => { e.stopPropagation(); if (await del(entity, id)) onDone(); }}>{label}</button>;
}
