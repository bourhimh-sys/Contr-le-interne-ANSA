import { useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Field, Modal, PageHeader, Select, inputCls, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FormModal } from '../components/FormModal';
import { dtfr } from '../lib/format';

export default function Users() {
  const toast = useToast(); const { me } = useApp();
  const confirm = useConfirm(); const [showDeleted, setShowDeleted] = useState(false);
  const list = useLoad(() => api.get('/users' + (showDeleted ? '?deleted=1' : '')), [showDeleted]); const roles = useLoad(() => api.get('/roles'), []);
  const [edit, setEdit] = useState<any>(null); const [club, setClub] = useState(false);
  const deps = useLoad(() => api.get('/departments'), []);
  const depName = (id: number) => (deps.data ?? []).find((d: any) => d.id === id)?.name ?? `n°${id}`;
  const roleOpts = (roles.data ?? []).map((r: any) => ({ value: r.value, label: r.label }));
  const roleLabel = (v: string) => roleOpts.find((r: any) => r.value === v)?.label ?? v;
  return (
    <>
      <PageHeader title="Utilisateurs et rôles" subtitle="Les permissions sont vérifiées côté serveur pour chaque opération." actions={<><Button onClick={() => setClub(true)}>Créer un autre club</Button><Button variant="primary" onClick={() => setEdit({ role: 'auditeur' })}>Nouvel utilisateur</Button></>} />
      <DataTable rows={list.data ?? []} onRowClick={(r) => !r.deleted_at && setEdit(r)}
        toolbar={<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />Afficher les comptes supprimés</label>}
        columns={[{ key: 'full_name', label: 'Nom' }, { key: 'email', label: 'Courriel' }, { key: 'role', label: 'Rôle', render: (r) => <span>{roleLabel(r.role)}{r.permissions && <Badge tone="info">droits ajustés</Badge>}</span> },
        { key: 'department_ids', label: 'Périmètre', render: (r) => (r.department_ids?.length ? r.department_ids.map(depName).join(', ') : 'Tout le club') },
        { key: 'access_until', label: 'Accès jusqu’au', render: (r) => (r.access_until ? <Badge tone={r.access_until < new Date().toISOString().slice(0, 10) ? 'bad' : 'warn'}>{r.access_until.split('-').reverse().join('/')}</Badge> : '—') },
        { key: 'active', label: 'État', render: (r) => <Badge tone={r.active ? 'good' : 'neutral'}>{r.active ? 'Actif' : 'Désactivé'}</Badge> }, { key: 'last_login_at', label: 'Dernière connexion', render: (r) => dtfr(r.last_login_at) },
        { key: 'del', label: '', render: (r) => (r.deleted_at ? <Badge tone="neutral">Supprimé le {dtfr(r.deleted_at)}</Badge> : r.id !== me?.user.id && <button className="text-xs text-red-700 hover:underline" onClick={async (e) => {
          e.stopPropagation();
          const c = await confirm({ title: 'Supprimer l’utilisateur', danger: true, confirmLabel: 'Supprimer', reason: true, reasonLabel: 'Motif (facultatif)', message: <>« {r.full_name} » ne pourra plus se connecter. Si ce compte a déjà saisi ou validé des données, son nom reste affiché sur ces saisies (historique) et l’adresse <b>{r.email}</b> redevient disponible pour un nouveau compte ; sinon, il est supprimé complètement. L’opération est inscrite au journal d’audit.</> });
          if (!c.ok) return;
          try { const x = await api.del(`/users/${r.id}`, { reason: c.reason }); toast(x.mode === 'retire' ? 'Compte supprimé ; son nom reste dans l’historique de ses saisies.' : 'Compte supprimé.'); invalidateRefs('/users'); list.reload(); }
          catch (err) { toast(errorText(err), 'bad'); }
        }}>Supprimer</button>) }]} />
      <Card title="Matrice des permissions" className="mt-4" pad={false}>
        <div className="overflow-x-auto"><table className="min-w-full text-xs"><tbody className="divide-y divide-stone-100">{(roles.data ?? []).map((r: any) => <tr key={r.value}><td className="whitespace-nowrap px-3 py-2 font-medium">{r.label}</td><td className="px-3 py-2"><div className="flex flex-wrap gap-1">{r.permissions.map((p: string) => <code key={p} className="rounded bg-stone-100 px-1 py-0.5">{p}</code>)}</div></td></tr>)}</tbody></table></div>
      </Card>
      {edit && <UserModal initial={edit} roles={roles.data ?? []} departments={deps.data ?? []} onClose={() => setEdit(null)} onSaved={() => { toast('Utilisateur enregistré.'); invalidateRefs('/users'); list.reload(); }} />}
      <FormModal open={club} onClose={() => setClub(false)} title="Créer un autre club (espace isolé)" fields={[
        { name: 'club_name', label: 'Nom du club', required: true }, { name: 'level', label: 'Niveau', type: 'select', required: true, options: [{ value: 'amateur', label: 'Amateur' }, { value: 'semi_professionnel', label: 'Semi-professionnel' }, { value: 'professionnel', label: 'Professionnel' }] },
        { name: 'admin_name', label: "Nom de l'administrateur", required: true, half: true }, { name: 'admin_email', label: "Courriel de l'administrateur", type: 'email', required: true, half: true },
        { name: 'admin_password', label: 'Mot de passe initial', type: 'password', required: true, help: 'Le nouvel administrateur se connecte avec ce compte ; les données des clubs sont strictement séparées.' }]} initial={{ level: 'amateur' }}
        onSubmit={async (p) => { const r = await api.post('/clubs', p); toast(`Club créé. Administrateur : ${r.admin}`); }} />
    </>
  );
}

const GROUPS: [string, [string, string][]][] = [
  ['Pilotage', [['dashboard.read', 'Tableau de bord'], ['kpi.read', 'Consulter les indicateurs'], ['kpi.target.propose', 'Proposer des objectifs'], ['kpi.target.approve', 'Approuver des objectifs'], ['kpi.review', 'Commenter / valider les indicateurs'],
    ['alerts.read', 'Consulter les alertes'], ['alerts.manage', 'Traiter les alertes'], ['alerts.rules', 'Paramétrer les alertes'], ['reports.read', 'Consulter les rapports'], ['reports.generate', 'Générer des rapports'], ['reports.validate', 'Valider des rapports']]],
  ['Finances', [['finance.read', 'Consulter recettes, dépenses, budget'], ['finance.write', 'Saisir recettes et dépenses'], ['finance.validate', 'Valider des opérations'], ['validated.edit', 'Modifier / supprimer une opération validée'],
    ['budget.write', 'Préparer le budget'], ['budget.approve', 'Approuver le budget'], ['treasury.write', 'Trésorerie (comptes, relevés)'], ['contracts.read', 'Consulter les contrats'], ['contracts.write', 'Gérer les contrats'], ['import.run', 'Importer des fichiers / relevés'], ['period.manage', 'Clôturer les périodes']]],
  ['Sport', [['sport.read', 'Consulter matchs, effectif, statistiques'], ['sport.write', 'Saisir matchs, joueurs, feuilles de match'], ['medical.read', 'Données médicales (confidentiel)']]],
  ['Formation', [['youth.read', 'Consulter la formation'], ['youth.write', 'Saisir séances, présences, évaluations']]],
  ['Management des risques', [['risk.read', 'Consulter les risques, KRI, incidents'], ['risk.write', 'Créer, évaluer, actions de traitement, incidents'], ['risk.validate', 'Valider ou rejeter les alertes, archiver, clôturer']]],
  ['École de loisirs', [['school.read', 'Consulter l’école (enfants, entraînements)'], ['school.families', 'Familles et dossiers des enfants'], ['school.write', 'Inscrire, modifier les dossiers'],
    ['school.finance.read', 'Consulter échéances, paiements, impayés'], ['school.finance', 'Encaisser, éditer les reçus'], ['school.validate', 'Valider remises, annulations, rappels'], ['school.stock', 'Gérer les équipements']]],
  ['Store & gestion du stock', [['store.read', 'Consulter le Store (catalogue, disponibilités)'], ['store.sell', 'Enregistrer les ventes et commandes, imprimer les reçus'], ['store.stock', 'Mouvements, réceptions, inventaires'], ['store.manage', 'Gérer produits, clients, retours, ventes'],
    ['store.purchase', 'Gérer fournisseurs et achats'], ['store.validate', 'Valider commandes, inventaires, annulations'], ['store.finance.read', 'Consulter chiffre d’affaires, marges, rapprochement'], ['store.pay', 'Payer les fournisseurs'], ['store.equip', 'Remettre les équipements aux joueurs et au staff']]],
  ['Gouvernance', [['governance.read', 'Consulter les plans d’action'], ['governance.write', 'Gérer les plans d’action']]],
  ['Archives', [['archives.read', 'Consulter les comptes rendus'], ['archives.import', 'Archiver des documents'], ['archives.edit', 'Corriger / valider les fiches'], ['archives.export', 'Exporter'], ['archives.confidential', 'Documents confidentiels']]],
  ['Contrôle', [['audit.read', 'Journal d’audit']]],
];

function UserModal({ initial, roles, departments, onClose, onSaved }: { initial: any; roles: any[]; departments: any[]; onClose: () => void; onSaved: () => void }) {
  const { me } = useApp();
  const [v, setV] = useState<any>({ full_name: '', email: '', role: 'stagiaire', password: '', active: true, ...initial, access_until: initial.access_until ?? '' });
  const [custom, setCustom] = useState<boolean>(!!initial.permissions);
  const [perms, setPerms] = useState<string[]>(initial.permissions ?? []);
  const [deps, setDeps] = useState<number[]>(initial.department_ids ?? []);
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const roleDefaults = (r: string) => roles.find((x) => x.value === r)?.permissions ?? [];
  useEffect(() => { if (!custom) setPerms(roleDefaults(v.role)); }, [v.role, custom, roles]); // eslint-disable-line
  const isAdmin = v.role === 'admin'; const self = initial.id === me?.user.id;
  const toggle = (p: string) => setPerms(perms.includes(p) ? perms.filter((x) => x !== p) : [...perms, p]);
  const save = async () => {
    setErr(null); setBusy(true);
    const body: any = { full_name: v.full_name, role: v.role, permissions: isAdmin || !custom ? null : perms, department_ids: isAdmin ? null : deps, access_until: v.access_until || null };
    if (v.password) body.password = v.password;
    if (initial.id) { body.active = v.active; if (self) { delete body.access_until; delete body.department_ids; } }
    else body.email = v.email;
    try { if (initial.id) await api.put(`/users/${initial.id}`, body); else await api.post('/users', body); onSaved(); onClose(); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open wide onClose={onClose} title={initial.id ? `Modifier ${initial.full_name}` : 'Nouvel utilisateur'} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={busy} onClick={save}>Enregistrer</Button></>}>
      <div className="space-y-4 text-sm">
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-900">{err}</div>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Nom complet"><input className={inputCls} value={v.full_name} onChange={(e) => setV({ ...v, full_name: e.target.value })} /></Field>
          <Field label="Courriel"><input className={inputCls} type="email" disabled={!!initial.id} value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
          <Field label="Rôle"><Select value={v.role} onChange={(x) => setV({ ...v, role: x })} options={roles.map((r) => ({ value: r.value, label: r.label }))} /></Field>
          <Field label={initial.id ? 'Nouveau mot de passe (vide = inchangé)' : 'Mot de passe initial'} help="10 caractères minimum dont un chiffre."><input className={inputCls} type="password" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} /></Field>
          {!isAdmin && !self && <Field label="Accès jusqu’au (facultatif)" help="Ex. fin de stage : le compte est bloqué automatiquement après cette date."><input className={inputCls} type="date" value={v.access_until} onChange={(e) => setV({ ...v, access_until: e.target.value })} /></Field>}
          {initial.id && !self && <label className="flex items-center gap-2 pt-6"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />Compte actif</label>}
        </div>
        {isAdmin ? <p className="rounded-md bg-stone-50 px-3 py-2 text-ink-600">Un administrateur a tous les droits sur tout le club.</p> : <>
          <div>
            <div className="mb-1 font-medium">Périmètre : départements</div>
            <p className="mb-2 text-xs text-ink-500">Aucun coché : accès à tout le club. Sinon, l’utilisateur ne voit et ne saisit que les données de ces départements (recettes et dépenses, équipes, catégories de jeunes, indicateurs et rapports du département). La trésorerie, les contrats, les alertes et les paramètres lui sont alors fermés.</p>
            <div className="flex flex-wrap gap-3">{departments.map((d) => <label key={d.id} className="flex items-center gap-1.5"><input type="checkbox" disabled={self} checked={deps.includes(d.id)} onChange={() => setDeps(deps.includes(d.id) ? deps.filter((x) => x !== d.id) : [...deps, d.id])} />{d.name}<span className="text-[11px] text-ink-500">({d.teams_count ?? 0} équipe(s), {d.categories_count ?? 0} catégorie(s) de jeunes)</span></label>)}</div>
            {deps.length > 0 && departments.filter((d) => deps.includes(d.id)).every((d) => !d.teams_count && !d.categories_count) && <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">⚠ Aucune équipe ni catégorie de jeunes n’est rattachée {deps.length > 1 ? 'à ces départements' : 'à ce département'} : cette personne ne verra <b>aucun match, joueur ni feuille de match</b>. Pour qu’elle consulte le sport, laissez le périmètre sur tout le club (aucune case cochée) ou choisissez le département de l’équipe (ex. Équipe première).</div>}
          </div>
          <div>
            <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={custom} onChange={(e) => { setCustom(e.target.checked); if (!e.target.checked) setPerms(roleDefaults(v.role)); }} />Ajuster les droits de cet utilisateur</label>
            <p className="mb-2 mt-1 text-xs text-ink-500">{custom ? 'Cochez exactement ce que cette personne peut faire.' : 'Droits standard du rôle (cochez la case ci-dessus pour les ajuster).'} La gestion des utilisateurs et des paramètres reste réservée aux administrateurs.</p>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{GROUPS.map(([g, items]) => (
              <div key={g} className="rounded-md border border-stone-200 p-2.5">
                <div className="mb-1 text-xs font-semibold uppercase text-ink-500">{g}</div>
                {items.map(([p, label]) => <label key={p} className={`flex items-center gap-2 py-0.5 ${!custom ? 'opacity-70' : ''}`}><input type="checkbox" disabled={!custom} checked={perms.includes(p)} onChange={() => toggle(p)} />{label}</label>)}
              </div>))}
            </div>
          </div>
        </>}
      </div>
    </Modal>
  );
}
