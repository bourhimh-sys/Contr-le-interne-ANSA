import { useEffect, useState } from 'react';
import { Button, Card, PageHeader, useConfirm } from '../components/ui';
import { useToast } from '../lib/hooks';
import { exportBackup, preUpgradeBackup, resetAll, scheduleRestore, status } from './boot';

export function BackupPage() {
  const confirm = useConfirm(); const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [pre, setPre] = useState<{ blob: Blob; info: any } | null>(null);
  useEffect(() => { preUpgradeBackup().then(setPre).catch(() => null); }, []);
  const download = async () => {
    setBusy(true);
    try {
      const blob = await exportBackup();
      const stamp = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Africa/Casablanca', dateStyle: 'short' }).format(new Date());
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `club-cdg-sauvegarde-${stamp}.tar.gz`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('Sauvegarde téléchargée. Conservez-la en lieu sûr (clé USB, stockage en ligne).');
    } catch (e: any) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const restore = async (file: File | undefined) => {
    if (!file) return;
    const c = await confirm({ title: 'Restaurer une sauvegarde', message: `Toutes les données actuelles de ce navigateur seront remplacées par le contenu de « ${file.name} ». L'application va redémarrer.`, danger: true, confirmLabel: 'Restaurer' });
    if (!c.ok) return;
    await scheduleRestore(file); location.reload();
  };
  const reset = async () => {
    const c = await confirm({ title: 'Effacer toutes les données locales', message: "Toutes les données enregistrées dans ce navigateur seront supprimées définitivement. Téléchargez une sauvegarde avant si nécessaire.", danger: true, reason: 'required', reasonLabel: 'Tapez « EFFACER » ou un motif pour confirmer', confirmLabel: 'Tout effacer' });
    if (!c.ok) return;
    await resetAll(); location.reload();
  };
  return (
    <>
      <PageHeader title="Sauvegarde locale" subtitle="Version autonome : les données sont enregistrées dans ce navigateur, sur cet ordinateur uniquement." />
      {status.restoreFailed && <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">Le fichier de restauration n'a pas pu être lu : vos données précédentes ont été conservées.</div>}
      {status.savedAt && <p className="mb-3 text-xs text-ink-500">Dernier enregistrement local : {status.savedAt.toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca' })}</p>}
      {!status.persistent && <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"><b>Attention :</b> le stockage du navigateur est indisponible{status.error ? ` (${status.error})` : ''}. Les données seront perdues à la fermeture de la page : téléchargez une sauvegarde avant de quitter, ou ouvrez le fichier dans Chrome, Edge ou Firefox hors navigation privée.</div>}
      {pre && <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
        {status.preUpgrade ? 'L’application vient d’être mise à jour.' : 'Une mise à jour de l’application a eu lieu.'} Vos données ont été copiées automatiquement juste avant la mise à jour du schéma{pre.info?.at ? ` (le ${new Date(pre.info.at).toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca' })})` : ''}{pre.info?.migrations ? ` — ${pre.info.migrations.join(', ')}` : ''}.
        <button className="ml-2 underline" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(pre.blob); a.download = 'club-cdg-sauvegarde-avant-mise-a-jour.tar'; a.click(); }}>Télécharger cette copie</button>
      </div>}
      {status.restored && <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">Sauvegarde restaurée avec succès.</div>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title="Télécharger une sauvegarde">
          <p className="mb-3 text-sm text-ink-600">Fichier unique contenant toute la base (opérations, budgets, pièces justificatives, journal d'audit). À faire au moins chaque semaine et avant toute mise à jour du fichier HTML.</p>
          <Button variant="primary" onClick={download} disabled={busy}>{busy ? 'Préparation…' : 'Télécharger la sauvegarde'}</Button>
        </Card>
        <Card title="Restaurer une sauvegarde">
          <p className="mb-3 text-sm text-ink-600">Remplace les données de ce navigateur par celles d'une sauvegarde (par exemple pour passer sur un autre ordinateur).</p>
          <input type="file" accept=".gz,.tgz,.tar.gz" className="block w-full text-sm file:mr-2 file:rounded file:border-0 file:bg-stone-100 file:px-3 file:py-1.5" onChange={(e) => restore(e.target.files?.[0])} />
        </Card>
        <Card title="Effacer les données locales">
          <p className="mb-3 text-sm text-ink-600">Supprime définitivement la base de ce navigateur (pour repartir de zéro ou retirer le club de démonstration).</p>
          <Button variant="danger" onClick={reset}>Tout effacer</Button>
        </Card>
      </div>
      <Card title="Bon à savoir" className="mt-4">
        <ul className="ml-4 list-disc space-y-1 text-sm text-ink-700">
          <li>Les données sont liées à ce navigateur et à l'emplacement du fichier : ouvrez toujours le même fichier, avec le même navigateur.</li>
          <li>Vider l'historique ou les « données de site » du navigateur efface la base : gardez une sauvegarde récente.</li>
          <li>Pour un usage à plusieurs (comité directeur, trésorier, staff) en même temps, installez la version serveur décrite dans le README.</li>
          <li>Le moteur de calcul, les contrôles et les permissions sont identiques à la version serveur.</li>
        </ul>
      </Card>
    </>
  );
}
