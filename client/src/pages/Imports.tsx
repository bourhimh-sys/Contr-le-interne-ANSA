import { useState } from 'react';
import { api, errorText } from '../lib/api';
import { useLoad, useToast } from '../lib/hooks';
import { useRef_, opts } from '../lib/refs';
import { Badge, Button, Card, Field, PageHeader, Select, Spinner, Stat, Tabs, inputCls, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { dfr, dtfr, label, mad } from '../lib/format';

const KINDS = [{ value: 'recettes', label: 'Recettes / créances' }, { value: 'depenses', label: 'Dépenses / factures' }, { value: 'mouvements', label: 'Mouvements bancaires (relevé)' }];

export default function Imports() {
  const [tab, setTab] = useState('import');
  return (
    <>
      <PageHeader title="Importation de données" subtitle="Excel ou CSV · prévisualisation, contrôles, détection des doublons. Aucune donnée existante n'est modifiée." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'import', label: 'Nouvel import' }, { value: 'historique', label: 'Historique' }, { value: 'correspondances', label: 'Correspondances de catégories' }]} />
      {tab === 'import' && <NewImport />}{tab === 'historique' && <History />}{tab === 'correspondances' && <Mappings />}
    </>
  );
}

function NewImport() {
  const toast = useToast(); const confirm = useConfirm();
  const accounts = useRef_('/accounts');
  const [kind, setKind] = useState('recettes'); const [acc, setAcc] = useState(''); const [file, setFile] = useState<File | null>(null);
  const [batch, setBatch] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState('all');
  const upload = async () => {
    if (!file) return; setBusy(true); setErr(null);
    const fd = new FormData(); fd.append('file', file); fd.append('kind', kind); if (kind === 'mouvements') fd.append('account_id', acc);
    try { setBatch(await api.post('/imports', fd)); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const rows = (batch?.rows ?? []).filter((r: any) => show === 'all' || r.status === show);
  return (
    <div className="space-y-4">
      <Card title="1. Choisir le type et le fichier">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4 md:items-end">
          <Field label="Type de données"><Select value={kind} onChange={(v) => { setKind(v); setBatch(null); }} options={KINDS} /></Field>
          {kind === 'mouvements' && <Field label="Compte bancaire"><Select value={acc} onChange={setAcc} options={opts(accounts, 'name', (a) => a.type === 'banque')} /></Field>}
          <Field label="Fichier (.xlsx ou .csv)"><input type="file" accept=".xlsx,.csv" className={inputCls} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setBatch(null); }} /></Field>
          <Button variant="primary" onClick={upload} disabled={!file || busy || (kind === 'mouvements' && !acc)}>{busy ? 'Analyse…' : 'Prévisualiser'}</Button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-ink-600">Modèles à télécharger : <a className="text-brand-700 underline" href={`/api/imports/templates/${kind}.xlsx`}>Excel</a><a className="text-brand-700 underline" href={`/api/imports/templates/${kind}.csv`}>CSV (séparateur ;)</a>
          <span className="text-ink-500">Dates JJ/MM/AAAA · montants en MAD (virgule décimale acceptée).</span></div>
        {err && <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
      </Card>
      {batch && (
        <Card title={`2. Contrôle du fichier « ${batch.filename} »`} actions={batch.status === 'previsualise' && <>
          <Button size="sm" onClick={async () => { try { setBatch(await api.post(`/imports/${batch.id}/reanalyze`)); toast('Fichier réanalysé.', 'info'); } catch (e) { toast(errorText(e), 'bad'); } }}>Réanalyser</Button>
          <Button size="sm" variant="danger" onClick={async () => { if ((await confirm({ title: "Annuler l'import", message: 'Aucune donnée ne sera importée.', danger: true })).ok) { await api.post(`/imports/${batch.id}/cancel`); setBatch({ ...batch, status: 'annule' }); toast('Import annulé.'); } }}>Annuler</Button>
          <Button size="sm" variant="primary" disabled={!batch.summary.ok} onClick={async () => {
            if (!(await confirm({ title: "Valider l'import", message: `${batch.summary.ok} ligne(s) valide(s) seront créées. ${batch.summary.erreurs + batch.summary.doublons} ligne(s) en erreur ou en doublon seront ignorées. Les données existantes ne sont jamais modifiées.` })).ok) return;
            try { const r = await api.post(`/imports/${batch.id}/validate`); toast(`${r.importees} ligne(s) importée(s), ${r.rejetees} ignorée(s).`); setBatch({ ...batch, status: 'valide' }); } catch (e) { toast(errorText(e), 'bad'); }
          }}>Valider l'import</Button></>}>
          <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-5"><Stat label="Lignes" value={batch.summary.total} /><Stat label="Valides" value={<span className="text-emerald-700">{batch.summary.ok}</span>} /><Stat label="Erreurs" value={<span className="text-red-700">{batch.summary.erreurs}</span>} /><Stat label="Doublons" value={<span className="text-amber-700">{batch.summary.doublons}</span>} /><Stat label="Statut" value={<Badge status={batch.status} />} /></div>
          {batch.summary.colonnes_ignorees?.length > 0 && <p className="mb-2 text-xs text-amber-800">Colonnes non reconnues ignorées : {batch.summary.colonnes_ignorees.join(', ')}</p>}
          <div className="mb-2"><Select className="w-48" value={show} onChange={setShow} options={[{ value: 'all', label: 'Toutes les lignes' }, { value: 'ok', label: 'Valides' }, { value: 'erreur', label: 'Erreurs' }, { value: 'doublon', label: 'Doublons' }]} /></div>
          <DataTable rows={rows} rowKey="line" searchable={false} pageSize={50} columns={[
            { key: 'line', label: 'Ligne' }, { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} /> },
            { key: 'summary', label: 'Contenu', render: (r) => <span className="text-xs">{kind === 'mouvements' ? `${dfr(r.values.mv_date)} · ${r.values.label} · ${mad(r.values.amount_cents)}` : `${r.values.reference ?? '(auto)'} · ${r.raw.categorie ?? ''} · ${r.raw.tiers ?? r.raw.fournisseur ?? ''} · ${mad(r.values.due_cents ?? r.values.planned_cents ?? r.values.invoiced_cents ?? r.values.committed_cents)}`}</span> },
            { key: 'errors', label: 'Contrôles', render: (r) => <span className="text-xs">{r.errors.map((e: string) => <span key={e} className="block text-red-700">{e}</span>)}{r.warnings.map((w: string) => <span key={w} className="block text-amber-700">{w}</span>)}</span> },
          ]} />
        </Card>
      )}
    </div>
  );
}

function History() {
  const list = useLoad(() => api.get('/imports'), []);
  if (list.loading) return <Spinner />;
  return <DataTable deletable={{ entity: 'import_batches', onDone: list.reload }} rows={list.data ?? []} columns={[
    { key: 'created_at', label: 'Date', render: (r) => dtfr(r.created_at) }, { key: 'kind', label: 'Type' }, { key: 'filename', label: 'Fichier' }, { key: 'created_by_name', label: 'Auteur' },
    { key: 'summary', label: 'Résultat', render: (r) => `${r.summary.total} lignes · ${r.summary.importees ?? r.summary.ok} ${r.status === 'valide' ? 'importées' : 'valides'} · ${r.summary.erreurs} erreurs · ${r.summary.doublons} doublons` },
    { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} /> }, { key: 'validated_by_name', label: 'Validé par', render: (r) => (r.validated_at ? `${r.validated_by_name} · ${dtfr(r.validated_at)}` : '—') },
  ]} />;
}

function Mappings() {
  const toast = useToast();
  const list = useLoad(() => api.get('/category-mappings'), []); const cats = useRef_('/categories');
  const [v, setV] = useState({ kind: 'depense', external_label: '', category_id: '' });
  return (
    <div className="space-y-4">
      <Card title="Nouvelle correspondance">
        <p className="mb-3 text-xs text-ink-500">Associez un libellé utilisé dans vos documents comptables (ex. « 6131 Locations ») à une catégorie de l'application.</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4 md:items-end">
          <Field label="Type"><Select value={v.kind} onChange={(x) => setV({ ...v, kind: x, category_id: '' })} options={[{ value: 'recette', label: 'Recette' }, { value: 'depense', label: 'Dépense' }]} /></Field>
          <Field label="Libellé externe"><input className={inputCls} value={v.external_label} onChange={(e) => setV({ ...v, external_label: e.target.value })} /></Field>
          <Field label="Catégorie de l'application"><Select value={v.category_id} onChange={(x) => setV({ ...v, category_id: x })} options={opts(cats, 'name', (c) => c.kind === v.kind)} /></Field>
          <Button variant="primary" disabled={!v.external_label || !v.category_id} onClick={async () => { try { await api.post('/category-mappings', { ...v, category_id: Number(v.category_id) }); setV({ ...v, external_label: '' }); list.reload(); toast('Correspondance ajoutée.'); } catch (e) { toast(errorText(e), 'bad'); } }}>Ajouter</Button>
        </div>
      </Card>
      <DataTable deletable={{ entity: 'category_mappings', onDone: list.reload }} rows={list.data ?? []} columns={[{ key: 'kind', label: 'Type', render: (r) => label(r.kind) }, { key: 'external_label', label: 'Libellé externe' }, { key: 'category_name', label: 'Catégorie' }, ]} />
    </div>
  );
}
