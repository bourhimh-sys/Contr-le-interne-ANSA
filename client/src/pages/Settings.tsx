import { useState } from 'react';
import { api, errorText } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Field, PageHeader, Select, Spinner, Tabs, inputCls, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { dfr, dtfr, label, monthLabel } from '../lib/format';
import { ExpenseRulesForm } from './expense-control';
import { useClubLogo, OFFICIAL_LOGO_URL, OFFICIAL_LOGO_SHA256 } from '../lib/logo';

export default function Settings() {
  const { can } = useApp();
  const [tab, setTab] = useState(can('settings.manage') ? 'club' : 'periodes');
  const tabs = [
    ...(can('settings.manage') ? [{ value: 'club', label: 'Club' }, { value: 'saisons', label: 'Saisons' }, { value: 'categories', label: 'Catégories budgétaires' }, { value: 'departements', label: 'Départements' }, { value: 'depenses', label: 'Contrôle des dépenses' }] : []),
    { value: 'tiers', label: 'Tiers' }, { value: 'periodes', label: 'Périodes et clôtures' },
    ...(can('settings.manage') ? [{ value: 'kpi', label: 'Définitions des KPI' }] : []),
  ];
  return (
    <>
      <PageHeader title="Paramètres" subtitle="Tout le paramétrage est propre au club : aucune catégorie, aucun seuil ni objectif n'est imposé." />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'depenses' && <ExpenseRulesForm />}{tab === 'club' && <Club />}{tab === 'saisons' && <Seasons />}{tab === 'categories' && <Categories />}{tab === 'departements' && <Departments />}
      {tab === 'tiers' && <ThirdParties />}{tab === 'periodes' && <Periods />}{tab === 'kpi' && <KpiDefs />}
    </>
  );
}

function Club() {
  const { me, refresh } = useApp(); const toast = useToast();
  const c = me!.club;
  const [v, setV] = useState({ name: c.name, short_name: c.short_name ?? '', level: c.level, logo_url: c.logo_url ?? '', primary_color: c.primary_color ?? '#226343', address: c.address ?? '', phone: c.phone ?? '', email: c.email ?? '',
    modules: c.modules, data_retention_years: c.data_retention_years });
  const save = async () => { try { await api.put('/club', v); await refresh(); toast('Paramètres du club enregistrés.'); } catch (e) { toast(errorText(e), 'bad'); } };
  const t = (k: string, l: string, type = 'text') => <Field label={l}><input type={type} className={inputCls} value={(v as any)[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Card title="Identité">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {t('name', 'Nom du club')}{t('short_name', 'Sigle')}
          <Field label="Niveau"><Select value={v.level} onChange={(x) => setV({ ...v, level: x })} options={[{ value: 'amateur', label: 'Amateur' }, { value: 'semi_professionnel', label: 'Semi-professionnel' }, { value: 'professionnel', label: 'Professionnel' }]} /></Field>
          <Field label="Couleur principale"><input type="color" className={inputCls + ' h-9 p-1'} value={v.primary_color} onChange={(e) => setV({ ...v, primary_color: e.target.value })} /></Field>
          {t('address', 'Adresse')}{t('phone', 'Téléphone')}{t('email', 'Courriel', 'email')}
        </div>
      </Card>
      <ClubLogo />
      <Card title="Modules et règles">
        <div className="space-y-3 text-sm">
          <div className="font-medium">Modules activés</div>
          {(['sport', 'formation', 'gouvernance'] as const).map((m) => <label key={m} className="flex items-center gap-2"><input type="checkbox" checked={v.modules[m] !== false} onChange={(e) => setV({ ...v, modules: { ...v.modules, [m]: e.target.checked } })} />{({ sport: 'Performance sportive', formation: 'Formation des jeunes', gouvernance: 'Gouvernance et actions' } as any)[m]}</label>)}
          <div className="pt-2 font-medium">Points au classement</div>
          <p className="text-ink-600">Règle officielle appliquée partout : victoire 3 points, nul 1 point, défaite 0 point.</p>
          <Field label="Durée de conservation des pièces (années)" help="Paramètre à aligner sur les obligations légales applicables au club (conservation comptable, loi 09-08 sur les données personnelles) ; à valider avec votre expert-comptable."><input type="number" min={1} className={inputCls} value={v.data_retention_years} onChange={(e) => setV({ ...v, data_retention_years: Number(e.target.value) })} /></Field>
        </div>
      </Card>
      <div className="xl:col-span-2"><Button variant="primary" onClick={save}>Enregistrer</Button></div>
    </div>
  );
}

// Logo : affiché dans l'application (barre latérale, image de profil, connexion, tableau de bord) et en en-tête des PDF.
// Par défaut, le fichier officiel fourni par le club, utilisé tel quel.
function ClubLogo() {
  const { refresh, me } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const logo = useClubLogo(); const [busy, setBusy] = useState(false);
  const version = me?.club?.logo_version; const isDefault = !!me?.club?.logo_official_default; const isOfficial = version === OFFICIAL_LOGO_SHA256;
  const send = async (blob: Blob, name: string) => {
    setBusy(true);
    try { const fd = new FormData(); fd.append('file', blob, name); await api.put('/club/logo', fd); await refresh(); toast('Logo enregistré : il figure désormais dans l’application et sur les PDF.'); }
    catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); }
  };
  return (
    <Card title="Logo du club">
      <div className="flex flex-wrap items-center gap-5 text-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-28 w-28 items-center justify-center overflow-hidden rounded-md border border-stone-200 bg-white">
            {logo ? <img src={logo} alt="Logo du club" className="h-full w-full object-contain" /> : <span className="text-center text-xs text-ink-500">Aucun logo</span>}
          </div>
          {logo && <img src={logo} alt="" aria-hidden="true" title="Image de profil" className="h-16 w-16 rounded-full object-cover ring-2 ring-stone-200" />}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          {isOfficial ? <p className="text-emerald-800">Logo officiel de Najah Souss, fichier d’origine sans retouche{isDefault ? ' (utilisé par défaut)' : ''}.</p>
            : logo ? <p className="text-amber-800">Le logo enregistré n’est pas le fichier officiel fourni par le club.</p> : null}
          <p className="text-ink-600">Le logo figure dans la barre latérale, en image de profil, sur la page de connexion, dans le tableau de bord et en en-tête des états PDF, des rapports et des reçus. Il est enregistré dans la base du club.</p>
          <div className="flex flex-wrap gap-2">
            <label className={`cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 font-medium hover:bg-stone-50 ${busy ? 'pointer-events-none opacity-50' : ''}`}>
              {logo ? 'Remplacer par une autre image' : 'Choisir une image'}
              <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) send(f, f.name); }} />
            </label>
            {!isOfficial && <Button disabled={busy} onClick={async () => { const b = await (await fetch(OFFICIAL_LOGO_URL)).blob(); send(b, 'logo-najah-souss-officiel.jpg'); }}>
              <span className="inline-flex items-center gap-2"><img src={OFFICIAL_LOGO_URL} alt="" className="h-5 w-5 rounded-full object-cover" />Utiliser le logo officiel NAJAH SOUSS</span></Button>}
            {logo && !isDefault && <Button disabled={busy} onClick={async () => { const c = await confirm({ title: 'Retirer le logo enregistré', message: 'Le logo enregistré sera retiré. Le logo officiel fourni par le club sera de nouveau utilisé par défaut.', confirmLabel: 'Retirer' }); if (!c.ok) return;
              try { await api.del('/club/logo'); await refresh(); toast('Logo enregistré retiré.'); } catch (e) { toast(errorText(e), 'bad'); } }}>Retirer le logo enregistré</Button>}
          </div>
        </div>
      </div>
    </Card>
  );
}

function Seasons() {
  const { reloadSeasons } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/seasons'), []); const [edit, setEdit] = useState<any>(null);
  return (
    <>
      <Button variant="primary" className="mb-3" onClick={() => setEdit({})}>Nouvelle saison</Button>
      <DataTable deletable={{ entity: 'seasons', onDone: () => { list.reload(); reloadSeasons(); } }} rows={list.data ?? []} searchable={false} onRowClick={setEdit} columns={[{ key: 'label', label: 'Saison' }, { key: 'start_date', label: 'Début', render: (r) => dfr(r.start_date) }, { key: 'end_date', label: 'Fin', render: (r) => dfr(r.end_date) }, { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status} /> }]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title="Saison" initial={edit} fields={[{ name: 'label', label: 'Libellé (ex. 2026-2027)', required: true }, { name: 'start_date', label: 'Début', type: 'date', required: true, half: true }, { name: 'end_date', label: 'Fin', type: 'date', required: true, half: true },
        { name: 'status', label: 'Statut', type: 'select', options: [{ value: 'ouverte', label: 'Ouverte' }, { value: 'cloturee', label: 'Clôturée' }] }]}
        onSubmit={async (p) => { if (edit.id) await api.put(`/seasons/${edit.id}`, p); else await api.post('/seasons', { ...p, status: p.status ?? 'ouverte' }); toast('Saison enregistrée.'); list.reload(); reloadSeasons(); }} />
    </>
  );
}

function Categories() {
  const toast = useToast();
  const list = useLoad(() => api.get('/categories'), []); const [edit, setEdit] = useState<any>(null);
  const fields: FieldSpec[] = [
    { name: 'kind', label: 'Type', type: 'select', required: true, half: true, options: [{ value: 'recette', label: 'Recette' }, { value: 'depense', label: 'Dépense' }] }, { name: 'code', label: 'Code', required: true, half: true },
    { name: 'name', label: 'Libellé', required: true }, { name: 'sort', label: "Ordre d'affichage", type: 'number', half: true }, { name: 'active', label: 'Active', type: 'checkbox', half: true },
    { name: 'is_operating', label: "Recette d'exploitation (KPI F5)", type: 'checkbox', half: true, showIf: (v) => v.kind === 'recette' }, { name: 'is_transfer', label: 'Revenu de transfert (suivi séparé)', type: 'checkbox', half: true, showIf: (v) => v.kind === 'recette' },
    { name: 'is_personnel', label: 'Charge de personnel (KPI F5)', type: 'checkbox', half: true, showIf: (v) => v.kind === 'depense' }, { name: 'is_sport', label: 'Dépense sportive (coût par point)', type: 'checkbox', half: true, showIf: (v) => v.kind === 'depense' },
    { name: 'is_youth', label: 'Dépense de formation', type: 'checkbox', half: true, showIf: (v) => v.kind === 'depense' },
  ];
  const flags = (r: any) => [r.is_operating && r.kind === 'recette' && 'exploitation', r.is_transfer && 'transfert', r.is_personnel && 'personnel', r.is_sport && 'sport', r.is_youth && 'formation'].filter(Boolean).join(' · ');
  return (
    <>
      <Button variant="primary" className="mb-3" onClick={() => setEdit({ kind: 'depense', active: true, is_operating: true })}>Nouvelle catégorie</Button>
      <DataTable deletable={{ entity: 'categories', onDone: () => { list.reload(); invalidateRefs('/categories'); } }} rows={list.data ?? []} onRowClick={setEdit} pageSize={50} columns={[{ key: 'kind', label: 'Type', render: (r) => label(r.kind) }, { key: 'code', label: 'Code' }, { key: 'name', label: 'Libellé' }, { key: 'flags', label: 'Périmètres KPI', render: flags, searchValue: flags }, { key: 'active', label: 'État', render: (r) => <Badge tone={r.active ? 'good' : 'neutral'}>{r.active ? 'Active' : 'Inactive'}</Badge> }]} />
      <p className="mt-2 text-xs text-ink-500">Les cases à cocher définissent le périmètre des ratios (masse salariale, coût sportif, coût de formation). Une catégorie utilisée ne peut pas être supprimée : désactivez-la.</p>
      <FormModal open={!!edit} onClose={() => setEdit(null)} title="Catégorie" initial={edit} fields={fields}
        onSubmit={async (p) => { if (edit.id) await api.put(`/categories/${edit.id}`, p); else await api.post('/categories', p); toast('Catégorie enregistrée.'); invalidateRefs('/categories'); list.reload(); }} />
    </>
  );
}

function Departments() {
  const toast = useToast();
  const list = useLoad(() => api.get('/departments'), []); const [edit, setEdit] = useState<any>(null);
  return (
    <>
      <Button variant="primary" className="mb-3" onClick={() => setEdit({ active: true })}>Nouveau département</Button>
      <DataTable deletable={{ entity: 'departments', onDone: () => { list.reload(); invalidateRefs('/departments'); } }} rows={list.data ?? []} searchable={false} onRowClick={setEdit} columns={[{ key: 'name', label: 'Département / activité' }, { key: 'active', label: 'État', render: (r) => <Badge tone={r.active ? 'good' : 'neutral'}>{r.active ? 'Actif' : 'Inactif'}</Badge> }]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title="Département" initial={edit} fields={[{ name: 'name', label: 'Nom', required: true }, { name: 'active', label: 'Actif', type: 'checkbox' }]}
        onSubmit={async (p) => { if (edit.id) await api.put(`/departments/${edit.id}`, p); else await api.post('/departments', p); toast('Département enregistré.'); invalidateRefs('/departments'); list.reload(); }} />
    </>
  );
}

function ThirdParties() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/third-parties'), []); const [edit, setEdit] = useState<any>(null);
  const types = ['sponsor', 'institution', 'fournisseur', 'joueur', 'staff', 'supporter', 'autre'];
  return (
    <>
      {can('finance.write') && <Button variant="primary" className="mb-3" onClick={() => setEdit({ type: 'fournisseur' })}>Nouveau tiers</Button>}
      <DataTable deletable={{ entity: 'third_parties', onDone: () => { list.reload(); invalidateRefs('/third-parties'); } }} rows={list.data ?? []} onRowClick={can('finance.write') ? setEdit : undefined} columns={[{ key: 'name', label: 'Nom' }, { key: 'type', label: 'Type' }, { key: 'ice', label: 'ICE' }, { key: 'contact', label: 'Contact' }]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title="Tiers" initial={edit} fields={[{ name: 'name', label: 'Nom / raison sociale', required: true }, { name: 'type', label: 'Type', type: 'select', required: true, half: true, options: types.map((t) => ({ value: t, label: t })) },
        { name: 'ice', label: 'ICE (facultatif)', half: true }, { name: 'contact', label: 'Contact' }]}
        onSubmit={async (p) => { if (edit.id) await api.put(`/third-parties/${edit.id}`, p); else await api.post('/third-parties', p); toast('Tiers enregistré.'); invalidateRefs('/third-parties'); list.reload(); }} />
    </>
  );
}

function Periods() {
  const { season, can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const list = useLoad(() => api.get('/periods'), []);
  if (!season) return <Spinner />;
  const months: string[] = []; let [y, m] = season.start_date.slice(0, 7).split('-').map(Number); const [ey, em] = season.end_date.slice(0, 7).split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) { months.push(`${y}-${String(m).padStart(2, '0')}-01`); m++; if (m > 12) { m = 1; y++; } }
  const st = (mm: string) => (list.data ?? []).find((p: any) => p.month === mm);
  const set = async (mm: string, status: string) => {
    const cur = st(mm)?.status ?? 'ouverte';
    const c = await confirm({ title: `${monthLabel(mm)} : ${label(status)}`, message: status === 'cloturee' ? 'Après clôture, aucune opération de ce mois ne pourra être créée ou modifiée sans réouverture par un administrateur.' : status === 'saisie_complete' ? 'Vous déclarez que toutes les opérations du mois sont saisies : les indicateurs du mois ne seront plus signalés comme provisoires.' : 'La période sera rouverte.', reason: cur === 'cloturee' ? 'required' : undefined });
    if (!c.ok) return;
    try { await api.put(`/periods/${mm}`, { status, reason: c.reason }); toast('Période mise à jour.'); list.reload(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  return (
    <Card title={`Complétude et clôture des mois — saison ${season.label}`} pad={false}>
      <table className="min-w-full text-sm"><thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-2 text-left">Mois</th><th className="px-3 text-left">État</th><th className="px-3 text-left">Mis à jour</th><th /></tr></thead>
        <tbody className="divide-y divide-stone-100">{months.map((mm) => { const p = st(mm); const s = p?.status ?? 'ouverte'; return (
          <tr key={mm}><td className="px-3 py-1.5 capitalize">{monthLabel(mm)}</td><td className="px-3"><Badge status={s} /></td><td className="px-3 text-xs text-ink-500">{p ? `${p.updated_by_name ?? ''} · ${dtfr(p.updated_at)}` : '—'}</td>
            <td className="px-3 text-right">{can('period.manage') && <div className="flex justify-end gap-1">
              {s !== 'saisie_complete' && s !== 'cloturee' && <Button size="sm" onClick={() => set(mm, 'saisie_complete')}>Saisie complète</Button>}
              {s !== 'cloturee' && <Button size="sm" onClick={() => set(mm, 'cloturee')}>Clôturer</Button>}
              {s !== 'ouverte' && <Button size="sm" variant="ghost" onClick={() => set(mm, 'ouverte')}>Rouvrir</Button>}</div>}</td></tr>); })}</tbody></table>
      <p className="px-3 py-2 text-xs text-ink-500">Un mois non déclaré « saisie complète » rend ses indicateurs provisoires ; en l'absence de toute opération, l'indicateur est affiché « Données manquantes » au lieu de zéro.</p>
    </Card>
  );
}

function KpiDefs() {
  const toast = useToast();
  const { seasonId, month } = useApp();
  const k = useLoad(() => api.get(`/kpis?season_id=${seasonId}&month=${month}`), [seasonId]);
  const [edit, setEdit] = useState<any>(null);
  return (
    <>
      <DataTable rows={(k.data?.items ?? []).map((i: any) => i.definition)} onRowClick={setEdit} pageSize={30} columns={[{ key: 'code', label: 'Code' }, { key: 'family', label: 'Famille' }, { key: 'name', label: 'Nom' }, { key: 'unit', label: 'Unité' }, { key: 'direction', label: 'Sens', render: (r) => r.direction.replace('_', ' ') }, { key: 'variance_mode', label: 'Écart' }, { key: 'responsible', label: 'Responsable' }]} />
      <p className="mt-2 text-xs text-ink-500">Les formules sont implémentées et testées dans le moteur de calcul ; seuls les libellés, le sens d'interprétation, le mode d'écart et le responsable sont modifiables ici.</p>
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={`KPI ${edit?.code}`} initial={edit} fields={[{ name: 'name', label: 'Nom', required: true }, { name: 'definition', label: 'Définition', type: 'textarea', required: true }, { name: 'source', label: 'Source', required: true },
        { name: 'direction', label: 'Sens', type: 'select', half: true, options: [{ value: 'hausse_favorable', label: 'Hausse favorable' }, { value: 'baisse_favorable', label: 'Baisse favorable' }, { value: 'neutre', label: 'Neutre' }] },
        { name: 'variance_mode', label: "Mode d'écart", type: 'select', half: true, options: [{ value: 'points', label: 'Points' }, { value: 'pourcentage', label: "% de l'objectif" }, { value: 'valeur', label: 'Valeur seule' }] },
        { name: 'responsible', label: 'Responsable', half: true }, { name: 'active', label: 'Actif', type: 'checkbox', half: true }, { name: 'interpretation', label: "Méthode d'interprétation", type: 'textarea' }]}
        onSubmit={async (p) => { await api.put(`/kpi-definitions/${edit.id}`, p); toast('Définition enregistrée.'); k.reload(); }} />
    </>
  );
}
