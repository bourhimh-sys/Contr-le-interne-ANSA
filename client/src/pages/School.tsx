// École de loisirs footballistique : tableau de bord, enfants et dossiers, familles, paiements et reçus, impayés et rappels,
// équipements, entraînements, paramètres. Les montants sont ceux du contrôle de gestion du club (aucune double saisie).
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Empty, ErrorBox, Field, Modal, PageHeader, Select, Spinner, Stat, Tabs, inputCls, useConfirm, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { dfr, mad, pct, todayISO, parseMad, centsToInput } from '../lib/format';

const MISSING = <span className="text-sm font-medium text-amber-700">Données manquantes</span>;
const money = (v: number | null | undefined) => (v == null ? MISSING : mad(v));
const ENR_STATUS: Record<string, [string, any]> = { dossier_en_cours: ['Dossier en cours', 'warn'], complet: ['Dossier complet', 'info'], actif: ['Actif', 'good'], suspendu: ['Suspendu', 'bad'], termine: ['Terminé', 'neutral'] };
const CH_STATUS: Record<string, [string, any]> = { prevue: ['Prévue', 'neutral'], facturee: ['Facturée', 'info'], annulee: ['Annulée', 'neutral'] };
const DOC_STATUS: Record<string, [string, any]> = { manquant: ['Manquant', 'warn'], recu: ['Reçu', 'good'], refuse: ['Refusé', 'bad'] };
const PERIODICITY: Record<string, string> = { unique: 'Une fois', saison: 'Une fois par saison (à l’inscription)', trimestre: 'Chaque trimestre', mois: 'Chaque mois' };
const DAYS = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const MONTHS = ['', 'janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const sb = (m: Record<string, [string, any]>, k: string) => <Badge tone={m[k]?.[1] ?? 'neutral'}>{m[k]?.[0] ?? k}</Badge>;

function useSchool() { return useLoad(() => api.get('/school/settings'), []); }

export default function School() {
  const { can } = useApp();
  const s = useSchool();
  const tabs = [
    { value: 'bord', label: 'Tableau de bord', show: true },
    { value: 'enfants', label: 'Enfants et dossiers', show: true },
    { value: 'familles', label: 'Familles', show: can('school.families') },
    { value: 'paiements', label: 'Paiements et reçus', show: can('school.finance.read') },
    { value: 'impayes', label: 'Impayés et rappels', show: can('school.finance.read') },
    { value: 'stock', label: 'Équipements', show: can('school.stock') || can('school.finance.read') },
    { value: 'sport', label: 'Entraînements', show: true },
    { value: 'param', label: 'Paramètres', show: true },
  ].filter((t) => t.show);
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('cdg.ecole.tab') || 'bord'; } catch { return 'bord'; } });
  useEffect(() => { try { localStorage.setItem('cdg.ecole.tab', tab); } catch { /* */ } }, [tab]);
  if (s.loading) return <Spinner />;
  if (s.error) return <ErrorBox error={s.error} onRetry={s.reload} />;
  const S = s.data;
  return (
    <>
      <PageHeader title={S?.settings?.activity_name ?? 'École de loisirs'} subtitle="Inscriptions, familles, encaissements, impayés, équipements et entraînements. Les montants alimentent le contrôle de gestion du club (département « École de loisirs »)." />
      {!S.initialized ? <Setup onDone={s.reload} /> : <>
        <Tabs tabs={tabs} value={tabs.some((t) => t.value === tab) ? tab : 'bord'} onChange={setTab} />
        {tab === 'bord' && <Dashboard S={S} />}
        {tab === 'enfants' && <Children S={S} />}
        {tab === 'familles' && <Families S={S} />}
        {tab === 'paiements' && <Payments S={S} />}
        {tab === 'impayes' && <Unpaid S={S} />}
        {tab === 'stock' && <Stock S={S} />}
        {tab === 'sport' && <Training S={S} />}
        {tab === 'param' && <Settings S={S} onChange={s.reload} />}
      </>}
    </>
  );
}

// ------------------------------------------------------------ Initialisation
function Setup({ onDone }: { onDone: () => void }) {
  const { can, reloadSeasons } = useApp(); const toast = useToast(); const [start, setStart] = useState('2026-11-01'); const [busy, setBusy] = useState(false);
  if (!can('settings.manage')) return <Empty>L’école de loisirs n’est pas encore paramétrée. Un administrateur doit l’initialiser.</Empty>;
  return (
    <Card title="Initialiser l’école de loisirs">
      <div className="space-y-3 text-sm">
        <p>L’initialisation crée, sans toucher aux données existantes :</p>
        <ul className="list-disc pl-5">
          <li>le département <b>École de loisirs</b> (recettes et dépenses de l’école dans le contrôle de gestion) ;</li>
          <li>les catégories de recettes (inscriptions, assurance, licences, cotisations, tenues) et de dépenses (encadrement, terrains, transport, matériel, licences et assurances reversées) ;</li>
          <li>les frais : inscription 300 MAD, assurance 100 MAD, licence 600 MAD par trimestre, cotisation 250 MAD par mois (échéance le 5), tenue 200 MAD ;</li>
          <li>une catégorie de jeunes par année de naissance, de 2014 à 2021 ;</li>
          <li>les horaires : mercredi 15 h – 18 h, samedi et dimanche 9 h – 12 h ; une caisse si le club n’en a pas ; la saison (juillet à juin) si elle n’existe pas encore.</li>
        </ul>
        <p>Tout reste modifiable ensuite dans l’onglet Paramètres.</p>
        <Field label="Date de début de l’activité" className="max-w-xs"><input type="date" className={inputCls} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Button variant="primary" disabled={busy} onClick={async () => { setBusy(true); try { const r = await api.post('/school/setup', { start_date: start }); toast(`École initialisée (${r.created.length} éléments créés).`); invalidateRefs(); reloadSeasons(); onDone(); } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); } }}>Initialiser l’école</Button>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------ Tableau de bord
function periodOf(kind: string, month: string, season: any) {
  if (kind === 'mois') { const e = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10); return { from: month, to: e }; }
  if (kind === 'trimestre') { const m = +month.slice(5, 7); const q0 = m - ((m - 1) % 3); const from = `${month.slice(0, 4)}-${String(q0).padStart(2, '0')}-01`; const e = new Date(Date.UTC(+month.slice(0, 4), q0 + 2, 0)).toISOString().slice(0, 10); return { from, to: e }; }
  return { from: season?.start_date ?? '', to: season?.end_date ?? '' };
}
function Dashboard({ S }: { S: any }) {
  const { month, season, seasonId, can } = useApp();
  const [kind, setKind] = useState('saison'); const [cat, setCat] = useState(''); const [fee, setFee] = useState('');
  const p = periodOf(kind, month, season);
  const d = useLoad(() => api.get('/school/dashboard' + qs({ season_id: seasonId, from: p.from, to: p.to, category_id: cat, fee_code: fee })), [seasonId, p.from, p.to, cat, fee]);
  const f = d.data?.finance;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Période"><Select value={kind} onChange={setKind} options={[{ value: 'mois', label: 'Mois sélectionné' }, { value: 'trimestre', label: 'Trimestre du mois sélectionné' }, { value: 'saison', label: 'Saison' }]} /></Field>
        <Field label="Catégorie"><Select value={cat} onChange={setCat} placeholder="Toutes" options={S.categories.map((c: any) => ({ value: c.id, label: c.name }))} /></Field>
        {can('school.finance.read') && <Field label="Type de frais"><Select value={fee} onChange={setFee} placeholder="Tous" options={S.fees.map((x: any) => ({ value: x.code, label: x.label }))} /></Field>}
        <span className="pb-2 text-xs text-ink-500">Du {dfr(p.from)} au {dfr(p.to)}</span>
      </div>
      {d.loading || !d.data ? <Spinner /> : <>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          <Stat label="Enfants inscrits" value={d.data.counts.inscrits} /><Stat label="Actifs" value={d.data.counts.actifs} />
          <Stat label="Dossiers incomplets" value={d.data.counts.dossiers_incomplets} /><Stat label="Familles" value={d.data.counts.familles} />
          <Stat label="Présence aux entraînements" value={d.data.presence ? pct(Number(d.data.presence.taux)) : MISSING} hint={d.data.presence ? `${d.data.presence.seances} séance(s)` : 'aucune présence saisie'} />
        </div>
        {f && <>
          <Card title="Recettes de l’école">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-6">
              <Stat label="Prévues" value={money(f.prevu_cents)} hint="échéances de la période" /><Stat label="Facturées" value={money(f.facture_cents)} hint="échues, montant net" />
              <Stat label="Encaissées" value={mad(f.encaisse_cents)} hint="paiements reçus" /><Stat label="Impayés" value={mad(f.impayes_cents)} hint="facturé − encaissé" />
              <Stat label="Taux de recouvrement" value={f.taux_recouvrement == null ? MISSING : pct(f.taux_recouvrement)} /><Stat label="Remises accordées" value={mad(f.remises_cents)} />
            </div>
            {f.par_frais.length > 0 && <table className="mt-3 min-w-full text-sm"><thead className="text-left text-[11px] uppercase text-ink-500"><tr><th className="py-1">Frais</th><th className="text-right">Facturé</th><th className="text-right">Encaissé</th></tr></thead>
              <tbody className="divide-y divide-stone-100">{f.par_frais.map((x: any) => <tr key={x.code}><td className="py-1">{x.label}</td><td className="text-right tabular-nums">{mad(x.facture)}</td><td className="text-right tabular-nums">{mad(x.encaisse)}</td></tr>)}</tbody></table>}
          </Card>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card title="Dépenses et résultat">
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <Stat label="Dépenses" value={money(f.depenses_cents)} /><Stat label="Coût moyen par enfant" value={money(f.cout_moyen_enfant_cents)} />
                <Stat label="Résultat" value={f.resultat_cents == null ? MISSING : <span className={f.resultat_cents < 0 ? 'text-red-700' : 'text-emerald-700'}>{mad(f.resultat_cents)}</span>} />
                <Stat label="Valeur du stock" value={mad(f.stock_value_cents)} hint={f.ruptures ? `${f.ruptures} article(s) sous le seuil` : undefined} />
              </div>
              {f.depenses_par_nature.length ? <ul className="mt-3 divide-y divide-stone-100 text-sm">{f.depenses_par_nature.map((x: any) => <li key={x.nature} className="flex justify-between py-1"><span>{x.nature}</span><span className="tabular-nums">{mad(x.montant_cents)}</span></li>)}</ul>
                : <p className="mt-3 text-sm text-amber-800">Aucune dépense de l’école sur la période : saisissez-les dans Dépenses (département « École de loisirs »).</p>}
              <p className="mt-3 text-[11px] text-ink-500">{f.methode}</p>
            </Card>
            <Card title="Budget de l’école (approuvé)">
              {f.budget ? <div className="grid grid-cols-2 gap-2"><Stat label="Recettes budgétées" value={mad(f.budget.recettes_cents)} hint={`réalisé : ${f.facture_cents == null ? '—' : mad(f.facture_cents)}`} /><Stat label="Dépenses budgétées" value={mad(f.budget.depenses_cents)} hint={`réalisé : ${f.depenses_cents == null ? '—' : mad(f.depenses_cents)}`} /></div>
                : <p className="text-sm text-amber-800">Données manquantes : aucune ligne de budget approuvée pour le département « École de loisirs » sur la période (menu Budget).</p>}
            </Card>
          </div>
        </>}
      </>}
    </div>
  );
}

// ------------------------------------------------------------ Enfants
function Children({ S }: { S: any }) {
  const { can, seasonId } = useApp();
  const [cat, setCat] = useState(''); const [status, setStatus] = useState('');
  const list = useLoad(() => api.get('/school/children' + qs({ season_id: seasonId, category_id: cat, status })), [seasonId, cat, status]);
  const alerts = useLoad(() => (can('school.families') ? api.get('/school/alerts') : Promise.resolve(null)), []);
  const [adding, setAdding] = useState(false); const [open, setOpen] = useState<number | null>(null);
  const reload = () => { list.reload(); alerts.reload(); };
  return (
    <>
      {alerts.data && (alerts.data.incomplete.length > 0 || alerts.data.expiring.length > 0) && <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        {alerts.data.incomplete.length > 0 && <div>⚠ {alerts.data.incomplete.length} dossier(s) incomplet(s) : {alerts.data.incomplete.slice(0, 6).map((x: any) => `${x.first_name} ${x.last_name} (${x.manquants.length} pièce(s))`).join(', ')}{alerts.data.incomplete.length > 6 ? '…' : ''}</div>}
        {alerts.data.expiring.length > 0 && <div>⚠ Expire bientôt ou expiré : {alerts.data.expiring.slice(0, 6).map((x: any) => `${x.first_name} ${x.last_name} – ${alerts.data.doc_labels[x.what] ?? x.what} (${dfr(x.until)})`).join(', ')}</div>}
      </div>}
      {list.loading ? <Spinner /> : <DataTable rows={list.data ?? []} onRowClick={(r) => setOpen(r.id)} empty="Aucun enfant inscrit pour cette saison."
        toolbar={<>
          <div className="w-52"><Select value={cat} onChange={setCat} placeholder="Toutes les catégories" options={S.categories.map((c: any) => ({ value: c.id, label: c.name }))} /></div>
          <div className="w-44"><Select value={status} onChange={setStatus} placeholder="Tous les statuts" options={Object.entries(ENR_STATUS).map(([value, [label]]) => ({ value, label }))} /></div>
          {can('school.write') && <Button variant="primary" onClick={() => setAdding(true)}>Inscrire un enfant</Button>}</>}
        columns={[
          { key: 'code', label: 'N°', className: 'whitespace-nowrap' }, { key: 'last_name', label: 'Enfant', render: (r) => <span className="font-medium">{r.last_name} {r.first_name}</span>, searchValue: (r) => `${r.last_name} ${r.first_name} ${r.code}` },
          { key: 'category_name', label: 'Catégorie' }, { key: 'status', label: 'Statut', render: (r) => (r.status ? sb(ENR_STATUS, r.status) : '—') },
          ...(can('school.families') ? [{ key: 'docs_ok', label: 'Dossier', render: (r: any) => <Badge tone={r.dossier_complet ? 'good' : 'warn'}>{r.docs_ok}/{r.docs_required}</Badge> }, { key: 'family_name', label: 'Famille', hideOnMobile: true }] : []),
          ...(can('school.finance.read') ? [{ key: 'reste_du_cents', label: 'Reste dû', align: 'right' as const, render: (r: any) => (Number(r.reste_du_cents) > 0 ? <span className="text-red-700">{mad(r.reste_du_cents)}</span> : '—') }] : []),
          { key: 'presence_pct', label: 'Présence', align: 'right', render: (r) => (r.presence_pct == null ? '—' : pct(Number(r.presence_pct))) },
        ]} />}
      {adding && <EnrollModal S={S} onClose={() => setAdding(false)} onDone={(id) => { reload(); setOpen(id); }} />}
      {open && <ChildModal S={S} id={open} onClose={() => { setOpen(null); reload(); }} />}
    </>
  );
}

const famFields: FieldSpec[] = [
  { name: 'name', label: 'Nom de la famille', required: true, placeholder: 'Famille …' },
  { name: 'guardian1_name', label: 'Représentant légal 1', required: true, half: true }, { name: 'guardian1_role', label: 'Lien', type: 'select', required: true, half: true, options: ['père', 'mère', 'représentant légal'].map((x) => ({ value: x, label: x })) },
  { name: 'guardian1_phone', label: 'Téléphone', half: true }, { name: 'guardian1_email', label: 'Courriel', type: 'email', half: true },
  { name: 'guardian2_name', label: 'Représentant légal 2 (facultatif)', half: true }, { name: 'guardian2_role', label: 'Lien', type: 'select', half: true, options: ['père', 'mère', 'représentant légal'].map((x) => ({ value: x, label: x })) },
  { name: 'guardian2_phone', label: 'Téléphone 2', half: true }, { name: 'guardian2_email', label: 'Courriel 2', type: 'email', half: true },
  { name: 'address', label: 'Adresse' }, { name: 'id_document', label: 'Pièce d’identité présentée', type: 'select', half: true, options: ['CNIE', 'passeport', 'autre'].map((x) => ({ value: x, label: x })), help: 'Le numéro n’est pas enregistré.' },
  { name: 'consent_data_at', label: 'Consentement au traitement des données (date)', type: 'date', half: true, help: 'Loi 09-08 : consentement écrit du représentant légal.' },
  { name: 'consent_image', label: 'Autorise l’utilisation de l’image de l’enfant', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' },
];

function EnrollModal({ S, onClose, onDone }: { S: any; onClose: () => void; onDone: (childId: number) => void }) {
  const { seasonId, seasons } = useApp(); const toast = useToast();
  const fams = useLoad(() => api.get('/school/families'), []);
  const [v, setV] = useState<any>({ last_name: '', first_name: '', birth_date: '', enrolled_on: todayISO(), season_id: seasonId, with_tenue: true, family_id: '', category: '' });
  const [fam, setFam] = useState<any>({ guardian1_role: 'père' }); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const by = Number(v.birth_date.slice(0, 4));
  const autoCat = S.categories.find((c: any) => c.name.includes(String(by)));
  const st = S.settings; const outOfRange = v.birth_date && (by < st.birth_year_min || by > st.birth_year_max);
  const save = async () => {
    setErr(null); setBusy(true);
    try {
      const body: any = { last_name: v.last_name, first_name: v.first_name, birth_date: v.birth_date, season_id: Number(v.season_id), enrolled_on: v.enrolled_on, with_tenue: v.with_tenue, youth_category_id: v.category ? Number(v.category) : null };
      if (v.family_id) body.family_id = Number(v.family_id); else body.family = Object.fromEntries(Object.entries(fam).filter(([, x]) => x !== '' && x != null));
      const r = await api.post('/school/children', body);
      toast(`${r.child.code} inscrit : ${r.charges} échéance(s) créée(s).`); onClose(); onDone(r.child.id);
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open wide onClose={onClose} title="Inscrire un enfant" footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={busy || !v.season_id || !v.last_name || !v.first_name || !v.birth_date || outOfRange} onClick={save}>Inscrire</Button></>}>
      <div className="space-y-4 text-sm">
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-900">{err}</div>}
        {!seasons.length && <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">Aucune saison n’est créée : ajoutez-la dans Paramètres &gt; Saisons avant d’inscrire un enfant.</div>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Nom *"><input className={inputCls} value={v.last_name} onChange={(e) => setV({ ...v, last_name: e.target.value })} /></Field>
          <Field label="Prénom *"><input className={inputCls} value={v.first_name} onChange={(e) => setV({ ...v, first_name: e.target.value })} /></Field>
          <Field label="Date de naissance *" error={outOfRange ? `Nés entre ${st.birth_year_min} et ${st.birth_year_max} uniquement` : undefined}><input type="date" className={inputCls} value={v.birth_date} onChange={(e) => setV({ ...v, birth_date: e.target.value })} /></Field>
          <Field label="Saison"><Select value={v.season_id} onChange={(x) => setV({ ...v, season_id: x })} options={seasons.map((s: any) => ({ value: s.id, label: s.label }))} /></Field>
          <Field label="Date d’inscription"><input type="date" className={inputCls} value={v.enrolled_on} onChange={(e) => setV({ ...v, enrolled_on: e.target.value })} /></Field>
          <Field label="Catégorie" help={autoCat && !v.category ? `Automatique : ${autoCat.name}` : undefined}><Select value={v.category} onChange={(x) => setV({ ...v, category: x })} placeholder="Selon l’année de naissance" options={S.categories.map((c: any) => ({ value: c.id, label: c.name }))} /></Field>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={v.with_tenue} onChange={(e) => setV({ ...v, with_tenue: e.target.checked })} />Facturer la tenue sportive ({mad(S.fees.find((x: any) => x.code === 'tenue')?.amount_cents)})</label>
        <div className="rounded-md border border-stone-200 p-3">
          <div className="mb-2 font-medium">Famille</div>
          <Field label="Famille déjà inscrite (frères et sœurs)"><Select value={v.family_id} onChange={(x) => setV({ ...v, family_id: x })} placeholder="— Nouvelle famille —" options={(fams.data ?? []).map((f: any) => ({ value: f.id, label: `${f.name} (${f.guardian1_name})` }))} /></Field>
          {!v.family_id && <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">{famFields.filter((f) => f.type !== 'textarea').map((f) => (
            <Field key={f.name} label={<>{f.label}{f.required && <span className="text-red-600"> *</span>}</>} help={f.help} className={f.half ? '' : 'sm:col-span-2'}>
              {f.type === 'select' ? <Select value={fam[f.name] ?? ''} onChange={(x) => setFam({ ...fam, [f.name]: x })} options={f.options!} placeholder="—" />
                : f.type === 'checkbox' ? <input type="checkbox" checked={!!fam[f.name]} onChange={(e) => setFam({ ...fam, [f.name]: e.target.checked })} />
                : <input type={f.type ?? 'text'} className={inputCls} value={fam[f.name] ?? ''} onChange={(e) => setFam({ ...fam, [f.name]: e.target.value })} placeholder={f.placeholder} />}
            </Field>))}</div>}
        </div>
        <p className="text-xs text-ink-500">L’inscription crée la fiche, le dossier à compléter (contrat, photos, pièce d’identité, autorisation, certificat médical) et l’échéancier de la saison. Rien n’est encaissé tant qu’un paiement n’est pas enregistré.</p>
      </div>
    </Modal>
  );
}

function ChildModal({ S, id, onClose }: { S: any; id: number; onClose: () => void }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const d = useLoad(() => api.get(`/school/children/${id}`), [id]);
  const [pay, setPay] = useState(false);
  const k = d.data; const enr = k?.enrollments?.[0];
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); d.reload(); } catch (e) { toast(errorText(e), 'bad'); } };
  return (
    <Modal open wide onClose={onClose} title={k ? `${k.code} – ${k.last_name} ${k.first_name}` : 'Enfant'}
      footer={<>{can('school.write') && k && <button className="mr-auto text-sm text-red-700 hover:underline" onClick={async () => {
        const c = await confirm({ title: 'Supprimer l’enfant', danger: true, reason: true, confirmLabel: 'Supprimer', message: 'La fiche, le dossier, l’échéancier non payé et la fiche joueur partent à la corbeille (restaurables). Si des paiements existent, passez plutôt l’inscription à « Terminé ».' });
        if (c.ok) run(() => api.del(`/school/children/${id}`, { reason: c.reason }), 'Enfant supprimé.').then(onClose);
      }}>Supprimer</button>}
        {can('school.finance') && k?.family && <Button variant="primary" onClick={() => setPay(true)}>Encaisser un paiement</Button>}<Button onClick={onClose}>Fermer</Button></>}>
      {d.loading || !k ? <Spinner /> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap gap-2">{enr && sb(ENR_STATUS, enr.status)}<Badge tone="neutral">{enr?.category_name ?? 'Sans catégorie'}</Badge><Badge tone="neutral">Né(e) en {k.birth_year}{k.birth_date ? ` (${dfr(k.birth_date)})` : ''}</Badge>
            {k.attendance?.seances > 0 && <Badge tone="info">Présence {Math.round((k.attendance.presences / k.attendance.seances) * 100)} % ({k.attendance.presences}/{k.attendance.seances})</Badge>}</div>
          {k.family && <p>Famille : <b>{k.family.name}</b> – {k.family.guardian1_name} ({k.family.guardian1_role}){k.family.guardian1_phone ? ` · ${k.family.guardian1_phone}` : ''}</p>}
          {enr && can('school.write') && <EnrollmentEditor enr={enr} S={S} onSaved={d.reload} />}
          {k.documents && <Card title="Dossier" pad={false}>
            <table className="min-w-full text-sm"><tbody className="divide-y divide-stone-100">{k.documents.filter((x: any) => x.enrollment_id === enr?.id).map((doc: any) => <DocRow key={doc.id} doc={doc} S={S} onChange={d.reload} />)}</tbody></table>
          </Card>}
          {k.charges && <Card title="Échéancier" pad={false}><ChargeTable rows={k.charges} onChange={d.reload} /></Card>}
          {k.equipment?.length > 0 && <Card title="Équipements remis" pad={false}><ul className="divide-y divide-stone-100">{k.equipment.map((m: any) => <li key={m.id} className="flex justify-between px-3 py-1.5"><span>{m.designation}{m.size ? ` (${m.size})` : ''} × {-m.quantity}</span><span className="text-ink-500">{dfr(m.move_date)}</span></li>)}</ul></Card>}
          {k.evaluations?.length > 0 && <Card title="Évaluations" pad={false}><ul className="divide-y divide-stone-100">{k.evaluations.map((e: any) => <li key={e.id} className="px-3 py-1.5">{dfr(e.eval_date)} · {e.score ?? '—'}/20 · {e.evaluator ?? ''} {e.comment ? `– ${e.comment}` : ''}</li>)}</ul></Card>}
          {k.enrollments.length > 1 && <p className="text-xs text-ink-500">Saisons : {k.enrollments.map((e: any) => `${e.season_label} (${ENR_STATUS[e.status]?.[0] ?? e.status})`).join(' · ')}</p>}
        </div>)}
      {pay && k?.family && <PaymentModal S={S} familyId={k.family.id} onClose={() => setPay(false)} onDone={d.reload} />}
    </Modal>
  );
}

function EnrollmentEditor({ enr, S, onSaved }: { enr: any; S: any; onSaved: () => void }) {
  const toast = useToast(); const confirm = useConfirm();
  const [v, setV] = useState<any>({ status: enr.status, youth_category_id: enr.youth_category_id ?? '', insurance_status: enr.insurance_status, insurance_until: enr.insurance_until ?? '', license_status: enr.license_status, license_number: enr.license_number ?? '', license_until: enr.license_until ?? '' });
  const save = async () => {
    const body: any = { ...v, youth_category_id: v.youth_category_id ? Number(v.youth_category_id) : null, insurance_until: v.insurance_until || null, license_until: v.license_until || null, license_number: v.license_number || null };
    if ((v.status === 'suspendu' || v.status === 'termine') && v.status !== enr.status) {
      const c = await confirm({ title: v.status === 'termine' ? 'Fin d’inscription' : 'Suspension', reason: 'required', confirmLabel: 'Confirmer', message: 'Les échéances futures non encore facturées et non payées seront annulées (les montants déjà facturés restent dus).' });
      if (!c.ok) return; body.cancel_future = true; body.reason = c.reason; body.left_on = todayISO();
    }
    try { const r = await api.put(`/school/enrollments/${enr.id}`, body); toast(r.cancelled_charges ? `Enregistré ; ${r.cancelled_charges} échéance(s) future(s) annulée(s).` : 'Enregistré.'); onSaved(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  return (
    <div className="grid grid-cols-2 gap-2 rounded-md border border-stone-200 p-3 md:grid-cols-4">
      <Field label="Statut"><Select value={v.status} onChange={(x) => setV({ ...v, status: x })} options={Object.entries(ENR_STATUS).map(([value, [label]]) => ({ value, label }))} /></Field>
      <Field label="Catégorie"><Select value={v.youth_category_id} onChange={(x) => setV({ ...v, youth_category_id: x })} options={S.categories.map((c: any) => ({ value: c.id, label: c.name }))} /></Field>
      <Field label="Assurance"><Select value={v.insurance_status} onChange={(x) => setV({ ...v, insurance_status: x })} options={[['a_souscrire', 'À souscrire'], ['en_cours', 'En cours'], ['valide', 'Valide'], ['expiree', 'Expirée']].map(([value, label]) => ({ value, label }))} /></Field>
      <Field label="Assurance jusqu’au"><input type="date" className={inputCls} value={v.insurance_until} onChange={(e) => setV({ ...v, insurance_until: e.target.value })} /></Field>
      <Field label="Licence"><Select value={v.license_status} onChange={(x) => setV({ ...v, license_status: x })} options={[['a_demander', 'À demander'], ['demandee', 'Demandée'], ['valide', 'Valide'], ['expiree', 'Expirée']].map(([value, label]) => ({ value, label }))} /></Field>
      <Field label="N° de licence"><input className={inputCls} value={v.license_number} onChange={(e) => setV({ ...v, license_number: e.target.value })} /></Field>
      <Field label="Licence jusqu’au"><input type="date" className={inputCls} value={v.license_until} onChange={(e) => setV({ ...v, license_until: e.target.value })} /></Field>
      <div className="flex items-end"><Button variant="primary" onClick={save}>Enregistrer</Button></div>
    </div>
  );
}

function DocRow({ doc, S, onChange }: { doc: any; S: any; onChange: () => void }) {
  const { can } = useApp(); const toast = useToast();
  const label = S.doc_types.find((x: any) => x.value === doc.doc_type)?.label ?? doc.doc_type;
  const medical = doc.doc_type === 'certificat_medical';
  const expired = doc.expires_on && doc.expires_on < todayISO();
  const set = async (body: any) => { try { await api.put(`/school/documents/${doc.id}`, body); onChange(); } catch (e) { toast(errorText(e), 'bad'); } };
  return (
    <tr>
      <td className="px-3 py-1.5">{label}{medical && <span className="ml-1 text-[11px] text-ink-500">(confidentiel)</span>}</td>
      <td className="w-36 px-2">{can('school.write') ? <Select value={doc.status} onChange={(x) => set({ status: x })} options={Object.entries(DOC_STATUS).map(([value, [l]]) => ({ value, label: l }))} /> : sb(DOC_STATUS, doc.status)}
        {expired && <div className="mt-0.5"><Badge tone="bad">Expiré</Badge></div>}</td>
      <td className="px-2">{(medical || doc.doc_type === 'piece_identite') && can('school.write') ? <input type="date" title="Date d’expiration" className={inputCls} value={doc.expires_on ?? ''} onChange={(e) => set({ expires_on: e.target.value || null })} /> : doc.expires_on ? dfr(doc.expires_on) : ''}</td>
      <td className="px-2 text-right">
        {doc.has_file && (!medical || can('medical.read')) && <a className="mr-2 text-xs text-brand-700 underline" href={`/api/school/documents/${doc.id}/file`} target="_blank" rel="noreferrer">Voir</a>}
        {can('school.write') && (!medical || can('medical.read')) && <label className="cursor-pointer text-xs text-brand-700 underline">Déposer<input type="file" accept=".pdf,.jpg,.jpeg,.png" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const fd = new FormData(); fd.append('file', f); try { await api.post(`/school/documents/${doc.id}/file`, fd); toast('Pièce enregistrée.'); onChange(); } catch (x) { toast(errorText(x), 'bad'); } }} /></label>}
        {medical && can('medical.read') && <div className="mt-1"><input className={inputCls} placeholder="Annotation médicale (confidentielle)" defaultValue={doc.medical_note ?? ''} onBlur={(e) => e.target.value !== (doc.medical_note ?? '') && set({ medical_note: e.target.value || null })} /></div>}
      </td>
    </tr>
  );
}

function ChargeTable({ rows, onChange }: { rows: any[]; onChange: () => void }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const discount = async (r: any) => {
    const v = window.prompt(`Remise sur « ${r.label} » (montant en MAD, tarif ${(r.amount_cents / 100).toFixed(2)})`, centsToInput(r.discount_cents)); if (v == null) return;
    const cents = parseMad(v); if (cents == null || Number.isNaN(cents)) { toast('Montant invalide.', 'bad'); return; }
    const c = await confirm({ title: 'Remise exceptionnelle', reason: 'required', confirmLabel: 'Accorder la remise', message: `Remise de ${mad(cents)} sur « ${r.label} ». Le motif est conservé dans l’historique.` }); if (!c.ok) return;
    try { await api.put(`/school/charges/${r.id}/discount`, { discount_cents: cents, reason: c.reason }); toast('Remise enregistrée.'); onChange(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  const cancel = async (r: any) => {
    const c = await confirm({ title: 'Annuler l’échéance', danger: true, reason: 'required', confirmLabel: 'Annuler l’échéance', message: `« ${r.label} » (${mad(r.net_cents)}) sera annulée ; la recette correspondante du club aussi.` }); if (!c.ok) return;
    try { await api.post(`/school/charges/${r.id}/cancel`, { reason: c.reason }); toast('Échéance annulée.'); onChange(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  if (!rows.length) return <p className="px-3 py-3 text-ink-500">Aucune échéance.</p>;
  return (
    <div className="overflow-x-auto"><table className="min-w-full text-sm">
      <thead className="bg-stone-50 text-left text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5">Échéance</th><th className="px-2">Enfant</th><th className="px-2">Libellé</th><th className="px-2 text-right">Montant net</th><th className="px-2 text-right">Payé</th><th className="px-2 text-right">Reste</th><th className="px-2">Statut</th><th /></tr></thead>
      <tbody className="divide-y divide-stone-100">{rows.map((r) => (
        <tr key={r.id} className={r.status === 'annulee' ? 'text-ink-400 line-through' : ''}>
          <td className="whitespace-nowrap px-3 py-1.5">{dfr(r.due_date)}</td><td className="px-2">{r.first_name}</td>
          <td className="px-2">{r.label}{Number(r.discount_cents) > 0 && <span className="block text-[11px] text-ink-500">remise {mad(r.discount_cents)} – {r.discount_reason}</span>}</td>
          <td className="px-2 text-right tabular-nums">{mad(r.net_cents)}</td><td className="px-2 text-right tabular-nums">{mad(r.paid_cents)}</td>
          <td className={cx('px-2 text-right tabular-nums', Number(r.rest_cents) > 0 && r.status === 'facturee' && 'text-red-700')}>{r.status === 'annulee' ? '—' : mad(r.rest_cents)}</td>
          <td className="px-2">{sb(CH_STATUS, r.status)}</td>
          <td className="whitespace-nowrap px-2 text-right text-xs">{r.status !== 'annulee' && <>
            {can('school.validate') && <button className="text-brand-700 hover:underline" onClick={() => discount(r)}>Remise</button>}
            {can('school.finance') && Number(r.paid_cents) === 0 && <button className="ml-2 text-red-700 hover:underline" onClick={() => cancel(r)}>Annuler</button>}</>}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

// ------------------------------------------------------------ Familles et paiements
function Families({ S }: { S: any }) {
  const { can } = useApp(); const list = useLoad(() => api.get('/school/families'), []); const toast = useToast();
  const [open, setOpen] = useState<number | null>(null); const [adding, setAdding] = useState(false);
  return (
    <>
      {list.loading ? <Spinner /> : <DataTable rows={list.data ?? []} onRowClick={(r) => setOpen(r.id)} deletable={{ entity: 'school_families', onDone: list.reload }}
        toolbar={can('school.write') && <Button variant="primary" onClick={() => setAdding(true)}>Nouvelle famille</Button>}
        columns={[{ key: 'name', label: 'Famille', render: (r) => <span className="font-medium">{r.name}</span> }, { key: 'guardian1_name', label: 'Représentant légal' }, { key: 'guardian1_phone', label: 'Téléphone' },
          { key: 'enfants', label: 'Enfants', align: 'right' },
          ...(can('school.finance.read') ? [{ key: 'facture_cents', label: 'Facturé', align: 'right' as const, render: (r: any) => mad(r.facture_cents) }, { key: 'encaisse_cents', label: 'Encaissé', align: 'right' as const, render: (r: any) => mad(r.encaisse_cents) },
            { key: 'reste', label: 'Reste dû', align: 'right' as const, sortValue: (r: any) => r.facture_cents - r.encaisse_cents, render: (r: any) => { const x = Number(r.facture_cents) - Number(r.encaisse_cents); return x > 0 ? <span className="text-red-700">{mad(x)}</span> : '—'; } }] : []),
          { key: 'consent_data_at', label: 'Consentement', render: (r) => (r.consent_data_at ? <Badge tone="good">{dfr(r.consent_data_at)}</Badge> : <Badge tone="warn">À recueillir</Badge>) }]} />}
      {adding && <FormModal open wide onClose={() => setAdding(false)} title="Nouvelle famille" fields={famFields} initial={{ guardian1_role: 'père' }} onSubmit={async (p) => { await api.post('/school/families', p); toast('Famille enregistrée.'); list.reload(); }} />}
      {open && <FamilyModal S={S} id={open} onClose={() => { setOpen(null); list.reload(); }} />}
    </>
  );
}
function FamilyModal({ S, id, onClose }: { S: any; id: number; onClose: () => void }) {
  const { can } = useApp(); const toast = useToast();
  const d = useLoad(() => api.get(`/school/families/${id}`), [id]);
  const [edit, setEdit] = useState(false); const [pay, setPay] = useState(false); const [child, setChild] = useState<number | null>(null);
  const f = d.data;
  return (
    <Modal open wide onClose={onClose} title={f ? f.name : 'Famille'} footer={<>
      {f && <a className="mr-auto text-sm text-brand-700 underline" href={`/api/school/families/${id}/export`}>Exporter ses données (loi 09-08)</a>}
      {can('school.write') && <Button onClick={() => setEdit(true)}>Modifier</Button>}
      {can('school.finance') && <Button variant="primary" onClick={() => setPay(true)}>Encaisser un paiement</Button>}<Button onClick={onClose}>Fermer</Button></>}>
      {d.loading || !f ? <Spinner /> : <div className="space-y-4 text-sm">
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <div>{f.guardian1_name} ({f.guardian1_role}) · {f.guardian1_phone ?? '—'} · {f.guardian1_email ?? ''}</div>
          {f.guardian2_name && <div>{f.guardian2_name} ({f.guardian2_role}) · {f.guardian2_phone ?? '—'}</div>}
          <div className="text-ink-500">Consentement données : {f.consent_data_at ? dfr(f.consent_data_at) : 'à recueillir'} · image : {f.consent_image ? 'autorisée' : 'non'}</div>
        </div>
        <Card title="Enfants" pad={false}><ul className="divide-y divide-stone-100">{f.children.map((k: any) => <li key={k.id}><button className="flex w-full justify-between px-3 py-1.5 text-left hover:bg-stone-50" onClick={() => setChild(k.id)}><span>{k.code} – {k.last_name} {k.first_name} · {k.category_name ?? ''}</span>{k.status && sb(ENR_STATUS, k.status)}</button></li>)}</ul></Card>
        {f.charges && <Card title="Échéancier de la famille" pad={false}><ChargeTable rows={f.charges} onChange={d.reload} /></Card>}
        {f.payments && <Card title="Paiements" pad={false}><PaymentList rows={f.payments} onChange={d.reload} /></Card>}
      </div>}
      {edit && f && <FormModal open wide onClose={() => setEdit(false)} title="Modifier la famille" fields={famFields} initial={f} onSubmit={async (p) => { await api.put(`/school/families/${id}`, p); toast('Famille mise à jour.'); d.reload(); }} />}
      {pay && <PaymentModal S={S} familyId={id} onClose={() => setPay(false)} onDone={d.reload} />}
      {child && <ChildModal S={S} id={child} onClose={() => { setChild(null); d.reload(); }} />}
    </Modal>
  );
}

function PaymentModal({ S, familyId, onClose, onDone }: { S: any; familyId: number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const charges = useLoad(() => api.get('/school/charges' + qs({ family_id: familyId })), [familyId]);
  const open = (charges.data ?? []).filter((c: any) => c.status !== 'annulee' && Number(c.rest_cents) > 0).sort((a: any, b: any) => (a.status === b.status ? a.due_date.localeCompare(b.due_date) : a.status === 'facturee' ? -1 : 1));
  const due = open.filter((c: any) => c.status === 'facturee').reduce((s: number, c: any) => s + Number(c.rest_cents), 0);
  const [v, setV] = useState<any>({ amount: '', paid_on: todayISO(), method: S.settings.payment_methods[0], account_id: S.settings.account_id ?? '', reference: '', payer_name: '' });
  const [manual, setManual] = useState(false); const [alloc, setAlloc] = useState<Record<number, string>>({});
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState<false | 'saving'>(false); const [done, setDone] = useState<any>(null);
  const amount = parseMad(v.amount ?? '') ?? 0;
  const preview = useMemo(() => { let left = amount; return open.map((c: any) => { const a = Math.max(0, Math.min(Number(c.rest_cents), left)); left -= a; return { ...c, a }; }).filter((c: any) => c.a > 0); }, [amount, charges.data]); // eslint-disable-line
  const save = async () => {
    setErr(null); setBusy('saving');
    try {
      const body: any = { family_id: familyId, paid_on: v.paid_on, amount_cents: amount, method: v.method, account_id: v.account_id ? Number(v.account_id) : null, reference: v.reference || null, payer_name: v.payer_name || null };
      if (manual) body.allocations = Object.entries(alloc).map(([k, x]) => ({ charge_id: Number(k), amount_cents: parseMad(x) ?? 0 })).filter((x) => x.amount_cents > 0);
      const r = await api.post('/school/payments', body); setDone(r); onDone(); toast(`Reçu ${r.receipt_no} enregistré.`);
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  if (done) return <Modal open onClose={onClose} title="Paiement enregistré" footer={<><a href={`/api/school/payments/${done.id}/receipt`} target="_blank" rel="noreferrer"><Button variant="primary">Imprimer le reçu {done.receipt_no}</Button></a><Button onClick={onClose}>Fermer</Button></>}>
    <p className="text-sm">Reçu <b>{done.receipt_no}</b> de {mad(done.amount_cents)} ({done.method}) enregistré. Les encaissements correspondants figurent dans les recettes du club.</p></Modal>;
  return (
    <Modal open wide onClose={onClose} title="Encaisser un paiement" footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!!busy || amount <= 0} onClick={save}>Enregistrer et éditer le reçu</Button></>}>
      <div className="space-y-3 text-sm">
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-900">{err}</div>}
        <p>Reste dû (échéances facturées) : <b className={due > 0 ? 'text-red-700' : ''}>{mad(due)}</b></p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Montant reçu (MAD) *"><input inputMode="decimal" className={inputCls} value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} placeholder={centsToInput(due)} /></Field>
          <Field label="Date"><input type="date" className={inputCls} value={v.paid_on} onChange={(e) => setV({ ...v, paid_on: e.target.value })} /></Field>
          <Field label="Mode de paiement"><Select value={v.method} onChange={(x) => setV({ ...v, method: x })} options={S.settings.payment_methods.map((m: string) => ({ value: m, label: m }))} /></Field>
          <Field label="Compte (caisse / banque)"><Select value={v.account_id} onChange={(x) => setV({ ...v, account_id: x })} options={S.accounts.map((a: any) => ({ value: a.id, label: `${a.name} (${a.type})` }))} /></Field>
          <Field label="Référence (virement, chèque…)"><input className={inputCls} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
          <Field label="Payé par"><input className={inputCls} value={v.payer_name} onChange={(e) => setV({ ...v, payer_name: e.target.value })} placeholder="Représentant légal" /></Field>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} />Choisir moi-même les échéances réglées</label>
        {charges.loading ? <Spinner /> : !manual ? (
          <div className="rounded-md bg-stone-50 p-2"><div className="mb-1 text-xs text-ink-500">Affectation automatique : les échéances facturées les plus anciennes d’abord, puis les échéances à venir (paiement d’avance).</div>
            {preview.length ? <ul>{preview.map((c: any) => <li key={c.id} className="flex justify-between"><span>{c.first_name} – {c.label} ({dfr(c.due_date)})</span><span className="tabular-nums">{mad(c.a)}</span></li>)}</ul> : <span className="text-ink-500">Saisissez le montant.</span>}</div>
        ) : (
          <table className="min-w-full text-sm"><tbody className="divide-y divide-stone-100">{open.map((c: any) => <tr key={c.id}><td className="py-1">{c.first_name} – {c.label} <span className="text-ink-500">({dfr(c.due_date)}, reste {mad(c.rest_cents)})</span></td>
            <td className="w-32"><input inputMode="decimal" className={inputCls} value={alloc[c.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [c.id]: e.target.value })} placeholder="0,00" /></td></tr>)}</tbody></table>
        )}
      </div>
    </Modal>
  );
}

function PaymentList({ rows, onChange }: { rows: any[]; onChange: () => void }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  if (!rows.length) return <p className="px-3 py-3 text-ink-500">Aucun paiement.</p>;
  return (
    <table className="min-w-full text-sm"><tbody className="divide-y divide-stone-100">{rows.map((p) => (
      <tr key={p.id} className={p.cancelled_at ? 'text-ink-400' : ''}>
        <td className="px-3 py-1.5 font-medium">{p.receipt_no}</td><td className="px-2">{dfr(p.paid_on)}</td>{p.family_name && <td className="px-2">{p.family_name}</td>}<td className="px-2">{p.method}</td>
        <td className="px-2 text-right tabular-nums">{mad(p.amount_cents)}</td><td className="px-2">{p.cancelled_at ? <Badge tone="bad">Annulé</Badge> : <Badge tone="good">Encaissé</Badge>}</td>
        <td className="whitespace-nowrap px-2 text-right text-xs"><a className="text-brand-700 underline" href={`/api/school/payments/${p.id}/receipt`} target="_blank" rel="noreferrer">Reçu</a>
          {!p.cancelled_at && can('school.validate') && <button className="ml-2 text-red-700 hover:underline" onClick={async () => {
            const c = await confirm({ title: `Annuler le reçu ${p.receipt_no}`, danger: true, reason: 'required', confirmLabel: 'Annuler le reçu', message: 'Les encaissements correspondants sont retirés des recettes du club. Le numéro de reçu reste attribué (il n’est jamais réutilisé).' });
            if (!c.ok) return; try { await api.post(`/school/payments/${p.id}/cancel`, { reason: c.reason }); toast('Reçu annulé.'); onChange(); } catch (e) { toast(errorText(e), 'bad'); }
          }}>Annuler</button>}</td>
      </tr>))}</tbody></table>
  );
}
function Payments({ S }: { S: any }) {
  void S;
  const { season } = useApp();
  const [from, setFrom] = useState(season?.start_date ?? ''); const [to, setTo] = useState(todayISO());
  const list = useLoad(() => api.get('/school/payments' + qs({ from, to })), [from, to]);
  const live = (list.data ?? []).filter((p: any) => !p.cancelled_at);
  return (
    <Card title="Paiements reçus" actions={<span className="text-sm">{live.length} reçu(s) · <b>{mad(live.reduce((s: number, p: any) => s + Number(p.amount_cents), 0))}</b></span>} pad={false}>
      <div className="flex flex-wrap gap-2 p-3"><Field label="Du"><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Au"><input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>
      {list.loading ? <Spinner /> : <PaymentList rows={list.data ?? []} onChange={list.reload} />}
    </Card>
  );
}

function waLink(phone: string | null, text: string) {
  const p = (phone ?? '').replace(/\D/g, '').replace(/^0/, '212');
  return `https://wa.me/${p}?text=${encodeURIComponent(text)}`;
}
function Unpaid({ S }: { S: any }) {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/school/unpaid'), []); const rem = useLoad(() => api.get('/school/reminders'), []);
  const [pay, setPay] = useState<number | null>(null);
  const act = async (id: number, action: string, body: any = {}) => { try { await api.post(`/school/reminders/${id}/${action}`, body); rem.reload(); } catch (e) { toast(errorText(e), 'bad'); } };
  const total = (list.data ?? []).reduce((s: number, f: any) => s + f.total_cents, 0);
  return (
    <div className="space-y-4">
      <Card title={`Impayés : ${mad(total)}`} actions={can('school.finance') && <Button size="sm" onClick={async () => { try { const r = await api.post('/school/reminders/prepare', {}); toast(`${r.prepared} rappel(s) préparé(s), à valider par le responsable.`); rem.reload(); } catch (e) { toast(errorText(e), 'bad'); } }}>Préparer les rappels</Button>} pad={false}>
        {list.loading ? <Spinner /> : !(list.data ?? []).length ? <p className="px-3 py-4 text-ink-500">Aucun impayé.</p> : <table className="min-w-full text-sm"><tbody className="divide-y divide-stone-100">{list.data!.map((f: any) => (
          <tr key={f.family_id}><td className="px-3 py-2"><div className="font-medium">{f.family_name}</div><div className="text-xs text-ink-500">{f.guardian}{f.phone ? ` · ${f.phone}` : ''}</div></td>
            <td className="px-2 text-xs">{f.lines.map((l: any) => <div key={l.charge_id}>{l.enfant} – {l.label} ({dfr(l.due_date)}, {l.days} j) : {mad(l.rest_cents)}</div>)}</td>
            <td className="px-2 text-right font-semibold tabular-nums text-red-700">{mad(f.total_cents)}</td>
            <td className="px-2 text-right">{can('school.finance') && <Button size="sm" onClick={() => setPay(f.family_id)}>Encaisser</Button>}</td></tr>))}</tbody></table>}
      </Card>
      <Card title="Rappels aux parents" pad={false}>
        <p className="px-3 pt-2 text-xs text-ink-500">Un rappel est préparé, relu et validé par le responsable, puis envoyé par vous (WhatsApp ou SMS) : aucun message ne part automatiquement.</p>
        {rem.loading ? <Spinner /> : !(rem.data ?? []).length ? <p className="px-3 py-4 text-ink-500">Aucun rappel.</p> : <ul className="divide-y divide-stone-100">{rem.data!.map((r: any) => (
          <li key={r.id} className="space-y-1 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2"><b>{r.family_name}</b><span className="tabular-nums">{mad(r.amount_cents)}</span>
              <Badge tone={r.status === 'envoye' ? 'good' : r.status === 'valide' ? 'info' : r.status === 'annule' ? 'neutral' : 'warn'}>{({ a_valider: 'À valider', valide: 'Validé', envoye: 'Envoyé', annule: 'Annulé' } as any)[r.status]}</Badge>
              <span className="text-xs text-ink-500">préparé le {dfr(r.created_at?.slice(0, 10))}{r.validated_by_name ? ` · validé par ${r.validated_by_name}` : ''}{r.sent_at ? ` · envoyé (${r.channel})` : ''}</span></div>
            <pre className="whitespace-pre-wrap rounded bg-stone-50 p-2 font-sans text-xs">{r.message}</pre>
            <div className="flex gap-3 text-xs">
              {r.status === 'a_valider' && can('school.validate') && <button className="text-brand-700 underline" onClick={() => act(r.id, 'validate')}>Valider</button>}
              {r.status === 'valide' && <><a className="text-brand-700 underline" href={waLink(r.guardian1_phone, r.message)} target="_blank" rel="noreferrer">Ouvrir dans WhatsApp</a>
                <button className="text-brand-700 underline" onClick={() => act(r.id, 'sent', { channel: 'WhatsApp' })}>Marquer comme envoyé</button></>}
              {(r.status === 'a_valider' || r.status === 'valide') && <button className="text-red-700 underline" onClick={() => act(r.id, 'cancel')}>Annuler</button>}
            </div>
          </li>))}</ul>}
      </Card>
      {pay && <PaymentModal S={S} familyId={pay} onClose={() => setPay(null)} onDone={() => { list.reload(); }} />}
    </div>
  );
}

// ------------------------------------------------------------ Équipements
function Stock({ S }: { S: any }) {
  void S;
  const { can, seasonId } = useApp(); const toast = useToast();
  const items = useLoad(() => api.get('/school/items'), []); const moves = useLoad(() => (can('school.stock') ? api.get('/school/stock/moves') : Promise.resolve([])), []);
  const kids = useLoad(() => api.get('/school/children' + qs({ season_id: seasonId })), [seasonId]);
  const [form, setForm] = useState<null | 'item' | 'purchase' | 'issue' | 'adjust'>(null); const [edit, setEdit] = useState<any>(null);
  const reload = () => { items.reload(); moves.reload(); };
  const itemOpts = (items.data ?? []).map((i: any) => ({ value: i.id, label: `${i.designation}${i.size ? ` (${i.size})` : ''} – stock ${i.stock}` }));
  const total = (items.data ?? []).reduce((s: number, i: any) => s + Number(i.stock_value_cents), 0);
  return (
    <div className="space-y-4">
      <Card title={`Articles · valeur du stock ${mad(total)}`} actions={can('school.stock') && <div className="flex gap-2"><Button size="sm" onClick={() => setForm('item')}>Nouvel article</Button><Button size="sm" onClick={() => setForm('purchase')}>Achat</Button><Button size="sm" variant="primary" onClick={() => setForm('issue')}>Remettre à un enfant</Button><Button size="sm" onClick={() => setForm('adjust')}>Retour / ajustement</Button></div>} pad={false}>
        {items.loading ? <Spinner /> : <DataTable rows={items.data ?? []} searchable={false} onRowClick={can('school.stock') ? setEdit : undefined} deletable={{ entity: 'school_items', onDone: reload }} empty="Aucun article."
          columns={[{ key: 'reference', label: 'Réf.' }, { key: 'designation', label: 'Désignation' }, { key: 'size', label: 'Taille' }, { key: 'kind', label: 'Type', render: (r) => (r.kind === 'tenue' ? 'Tenue' : 'Matériel') },
            { key: 'stock', label: 'Stock', align: 'right', render: (r) => (r.stock <= r.min_quantity ? <Badge tone={r.stock <= 0 ? 'bad' : 'warn'}>{r.stock <= 0 ? 'Rupture' : `${r.stock} (seuil)`}</Badge> : r.stock) },
            { key: 'distributed', label: 'Remis', align: 'right' }, { key: 'unit_cost_cents', label: 'Coût unitaire', align: 'right', render: (r) => mad(r.unit_cost_cents) },
            { key: 'sale_price_cents', label: 'Prix parents', align: 'right', render: (r) => mad(r.sale_price_cents) }, { key: 'stock_value_cents', label: 'Valeur', align: 'right', render: (r) => mad(r.stock_value_cents) }, { key: 'supplier', label: 'Fournisseur', hideOnMobile: true }]} />}
      </Card>
      {can('school.stock') && <Card title="Mouvements" pad={false}>{moves.loading ? <Spinner /> : <DataTable rows={moves.data ?? []} pageSize={15} columns={[{ key: 'move_date', label: 'Date', render: (r) => dfr(r.move_date) },
        { key: 'type', label: 'Type', render: (r) => ({ achat: 'Achat', remise: 'Remise', retour: 'Retour', ajustement: 'Ajustement' } as any)[r.type] }, { key: 'designation', label: 'Article', render: (r) => `${r.designation}${r.size ? ` (${r.size})` : ''}` },
        { key: 'quantity', label: 'Quantité', align: 'right' }, { key: 'last_name', label: 'Enfant', render: (r) => (r.last_name ? `${r.last_name} ${r.first_name}` : '—') }, { key: 'expense_reference', label: 'Dépense', render: (r) => r.expense_reference ?? '—' }, { key: 'notes', label: 'Note', hideOnMobile: true }]} />}</Card>}
      <FormModal open={form === 'item' || !!edit} onClose={() => { setForm(null); setEdit(null); }} title={edit ? 'Modifier l’article' : 'Nouvel article'} initial={edit ?? { kind: 'tenue', min_quantity: 0 }}
        fields={[{ name: 'reference', label: 'Référence', required: true, half: true }, { name: 'designation', label: 'Désignation', required: true, half: true }, { name: 'kind', label: 'Type', type: 'select', required: true, half: true, options: [{ value: 'tenue', label: 'Tenue (facturée aux parents)' }, { value: 'materiel', label: 'Matériel de l’école' }] },
          { name: 'size', label: 'Taille', half: true }, { name: 'sale_price_cents', label: 'Prix facturé aux parents', type: 'money', half: true }, { name: 'unit_cost_cents', label: 'Coût d’achat unitaire', type: 'money', half: true },
          { name: 'supplier', label: 'Fournisseur', half: true }, { name: 'min_quantity', label: 'Seuil d’alerte (stock minimal)', type: 'number', half: true }]}
        onSubmit={async (p) => { if (edit) await api.put(`/school/items/${edit.id}`, p); else await api.post('/school/items', p); toast('Article enregistré.'); reload(); }} />
      <FormModal open={form === 'purchase'} onClose={() => setForm(null)} title="Achat d’équipements" initial={{ move_date: todayISO(), record_expense: true }}
        fields={[{ name: 'item_id', label: 'Article', type: 'select', required: true, options: itemOpts }, { name: 'quantity', label: 'Quantité', type: 'number', required: true, half: true }, { name: 'unit_cost_cents', label: 'Prix d’achat unitaire', type: 'money', required: true, half: true },
          { name: 'move_date', label: 'Date d’achat', type: 'date', required: true, half: true }, { name: 'supplier', label: 'Fournisseur', half: true }, { name: 'invoice_ref', label: 'N° de facture', half: true },
          { name: 'record_expense', label: 'Enregistrer la dépense dans le contrôle de gestion (département École de loisirs)', type: 'checkbox', help: 'Décochez seulement si la facture est déjà saisie dans Dépenses : elle serait sinon comptée deux fois.' }]}
        onSubmit={async (p) => { await api.post('/school/stock/purchase', p); toast('Achat enregistré.'); reload(); }} />
      <FormModal open={form === 'issue'} onClose={() => setForm(null)} title="Remettre un équipement à un enfant" initial={{ move_date: todayISO(), quantity: 1 }}
        fields={[{ name: 'enrollment_id', label: 'Enfant', type: 'select', required: true, options: (kids.data ?? []).filter((k: any) => k.enrollment_id).map((k: any) => ({ value: k.enrollment_id, label: `${k.last_name} ${k.first_name} (${k.category_name ?? ''})` })) },
          { name: 'item_id', label: 'Article', type: 'select', required: true, options: itemOpts }, { name: 'quantity', label: 'Quantité', type: 'number', required: true, half: true }, { name: 'move_date', label: 'Date de remise', type: 'date', required: true, half: true },
          { name: 'second', label: 'Seconde tenue (l’enfant en a déjà reçu une)', type: 'checkbox' }, { name: 'bill_second', label: 'Facturer cette seconde tenue', type: 'checkbox', showIf: (v) => !!v.second }, { name: 'reason', label: 'Motif', showIf: (v) => !!v.second }]}
        onSubmit={async (p) => { await api.post('/school/stock/issue', { ...p, second: !!p.second, bill_second: !!p.bill_second }); toast('Remise enregistrée.'); reload(); }} />
      <FormModal open={form === 'adjust'} onClose={() => setForm(null)} title="Retour ou ajustement de stock" initial={{ move_date: todayISO(), type: 'retour' }}
        fields={[{ name: 'item_id', label: 'Article', type: 'select', required: true, options: itemOpts }, { name: 'type', label: 'Type', type: 'select', required: true, half: true, options: [{ value: 'retour', label: 'Retour (entrée)' }, { value: 'ajustement', label: 'Ajustement d’inventaire' }] },
          { name: 'quantity', label: 'Quantité (+ entrée, − sortie)', type: 'number', required: true, half: true }, { name: 'move_date', label: 'Date', type: 'date', required: true, half: true }, { name: 'reason', label: 'Motif', required: true }]}
        onSubmit={async (p) => { await api.post('/school/stock/adjust', p); toast('Mouvement enregistré.'); reload(); }} />
    </div>
  );
}

// ------------------------------------------------------------ Entraînements, présences, éducateurs
function Training({ S }: { S: any }) {
  const { can, season } = useApp(); const toast = useToast();
  const [from, setFrom] = useState(todayISO()); const [to, setTo] = useState(() => { const d = new Date(); d.setDate(d.getDate() + 28); return d.toISOString().slice(0, 10); });
  const att = useLoad(() => api.get('/school/attendance' + qs({ from: season?.start_date, to: season?.end_date })), [season?.id]);
  const edu = useLoad(() => api.get('/school/educators'), []); const [eduEdit, setEduEdit] = useState<any>(null);
  const sched = (S.settings.schedule ?? []).map((x: any) => `${DAYS[x.jour]} ${x.debut}–${x.fin}`).join(' · ');
  return (
    <div className="space-y-4">
      <Card title="Planifier les entraînements">
        <div className="flex flex-wrap items-end gap-2 text-sm">
          <span className="w-full text-ink-600">Horaires : {sched || '—'}. Les séances sont créées pour chaque catégorie de l’école ; les présences se saisissent dans <Link className="text-brand-700 underline" to="/formation">Formation des jeunes &gt; Séances</Link>.</span>
          <Field label="Du"><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Au"><input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          {can('youth.write') && <Button variant="primary" onClick={async () => { try { const r = await api.post('/school/sessions/plan', { from, to }); toast(`${r.created} séance(s) créée(s).`); att.reload(); } catch (e) { toast(errorText(e), 'bad'); } }}>Créer les séances</Button>}
        </div>
      </Card>
      <Card title="Présences par catégorie (saison)" pad={false}>{att.loading ? <Spinner /> : <table className="min-w-full text-sm"><thead className="bg-stone-50 text-left text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5">Catégorie</th><th className="px-2 text-right">Inscrits</th><th className="px-2 text-right">Séances</th><th className="px-2 text-right">Taux de présence</th></tr></thead>
        <tbody className="divide-y divide-stone-100">{att.data!.categories.map((c: any) => <tr key={c.id}><td className="px-3 py-1.5">{c.name}</td><td className="px-2 text-right">{c.inscrits}</td><td className="px-2 text-right">{c.seances}</td><td className="px-2 text-right">{c.taux == null ? MISSING : pct(Number(c.taux))}</td></tr>)}</tbody></table>}</Card>
      <Card title="Suivi individuel (présences)" pad={false}>{att.loading ? <Spinner /> : <DataTable rows={att.data!.children} pageSize={15} columns={[{ key: 'code', label: 'N°' }, { key: 'last_name', label: 'Enfant', render: (r) => `${r.last_name} ${r.first_name}` }, { key: 'category_name', label: 'Catégorie' }, { key: 'pointages', label: 'Séances pointées', align: 'right' }, { key: 'taux', label: 'Présence', align: 'right', render: (r) => (r.taux == null ? '—' : pct(Number(r.taux))) }]} />}</Card>
      <Card title="Éducateurs" actions={can('school.write') && <Button size="sm" onClick={() => setEduEdit({ category_ids: [] })}>Ajouter</Button>} pad={false}>
        {edu.loading ? <Spinner /> : <DataTable rows={edu.data ?? []} searchable={false} onRowClick={can('school.write') ? (r) => setEduEdit(r) : undefined} deletable={{ entity: 'school_educators', onDone: edu.reload }} empty="Aucun éducateur."
          columns={[{ key: 'full_name', label: 'Nom' }, { key: 'phone', label: 'Téléphone' }, { key: 'category_ids', label: 'Catégories', render: (r) => r.category_ids.map((id: number) => S.categories.find((c: any) => c.id === id)?.name ?? id).join(', ') || '—' }, { key: 'user_name', label: 'Compte', render: (r) => r.user_name ?? '—' }]} />}
      </Card>
      {eduEdit && <EducatorModal S={S} initial={eduEdit} onClose={() => setEduEdit(null)} onSaved={edu.reload} />}
    </div>
  );
}
function EducatorModal({ S, initial, onClose, onSaved }: { S: any; initial: any; onClose: () => void; onSaved: () => void }) {
  const toast = useToast(); const users = useLoad(() => api.get('/users'), []);
  const [v, setV] = useState<any>({ full_name: '', phone: '', ...initial, user_id: initial.user_id ?? '' });
  const save = async () => { try { const body = { full_name: v.full_name, phone: v.phone || null, user_id: v.user_id ? Number(v.user_id) : null, category_ids: v.category_ids }; if (initial.id) await api.put(`/school/educators/${initial.id}`, body); else await api.post('/school/educators', body); toast('Éducateur enregistré.'); onSaved(); onClose(); } catch (e) { toast(errorText(e), 'bad'); } };
  return (
    <Modal open onClose={onClose} title={initial.id ? 'Modifier l’éducateur' : 'Nouvel éducateur'} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!v.full_name} onClick={save}>Enregistrer</Button></>}>
      <div className="space-y-3 text-sm">
        <Field label="Nom complet"><input className={inputCls} value={v.full_name} onChange={(e) => setV({ ...v, full_name: e.target.value })} /></Field>
        <Field label="Téléphone"><input className={inputCls} value={v.phone ?? ''} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
        <Field label="Compte utilisateur (facultatif)" help="Pour qu’il saisisse les présences : rôle « Éducateur »."><Select value={v.user_id} onChange={(x) => setV({ ...v, user_id: x })} placeholder="—" options={(users.data ?? []).map((u: any) => ({ value: u.id, label: u.full_name }))} /></Field>
        <div><div className="mb-1 font-medium">Catégories encadrées</div><div className="flex flex-wrap gap-3">{S.categories.map((c: any) => <label key={c.id} className="flex items-center gap-1"><input type="checkbox" checked={v.category_ids.includes(c.id)} onChange={() => setV({ ...v, category_ids: v.category_ids.includes(c.id) ? v.category_ids.filter((x: number) => x !== c.id) : [...v.category_ids, c.id] })} />{c.name.replace('École – ', '')}</label>)}</div></div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ Paramètres
function Settings({ S, onChange }: { S: any; onChange: () => void }) {
  const { can } = useApp(); const toast = useToast(); const admin = can('settings.manage');
  const st = S.settings;
  const [v, setV] = useState<any>({ ...st, payment_methods: st.payment_methods.join(', '), season_months: st.season_months.join(', '), reminder_text: st.reminder_text ?? S.default_reminder });
  const [fees, setFees] = useState<any[]>(S.fees);
  const save = async () => {
    try {
      await api.put('/school/settings', { activity_name: v.activity_name, birth_year_min: Number(v.birth_year_min), birth_year_max: Number(v.birth_year_max), start_date: v.start_date || null, schedule: v.schedule,
        monthly_due_day: Number(v.monthly_due_day), season_months: String(v.season_months).split(/[ ,;]+/).filter(Boolean).map(Number), account_id: v.account_id ? Number(v.account_id) : null,
        payment_methods: String(v.payment_methods).split(',').map((x) => x.trim()).filter(Boolean), receipt_prefix: v.receipt_prefix, reminder_text: v.reminder_text });
      for (const f of fees) { const o = S.fees.find((x: any) => x.id === f.id); if (JSON.stringify(o) !== JSON.stringify(f)) await api.put(`/school/fee-types/${f.id}`, { label: f.label, amount_cents: f.amount_cents, periodicity: f.periodicity, mandatory: f.mandatory, active: f.active }); }
      toast('Paramètres enregistrés. Les nouveaux tarifs s’appliquent aux prochaines inscriptions.'); onChange();
    } catch (e) { toast(errorText(e), 'bad'); }
  };
  const inp = (k: string, type = 'text') => <input type={type} disabled={!admin} className={inputCls} value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />;
  return (
    <div className="space-y-4">
      {!admin && <p className="text-sm text-ink-500">Consultation : seul un administrateur modifie les paramètres de l’école.</p>}
      <Card title="Activité">
        <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <Field label="Nom de l’activité" className="sm:col-span-2">{inp('activity_name')}</Field><Field label="Date de début">{inp('start_date', 'date')}</Field>
          <Field label="Nés à partir de (année)">{inp('birth_year_min', 'number')}</Field><Field label="Nés jusqu’en (année)">{inp('birth_year_max', 'number')}</Field>
          <Field label="Jour d’échéance des cotisations mensuelles">{inp('monthly_due_day', 'number')}</Field>
          <Field label="Mois de début des trimestres de licence" help={`Ex. 11, 2, 5, 8 (${String(v.season_months).split(/[ ,;]+/).filter(Boolean).map((m) => MONTHS[+m] ?? m).join(', ')})`}>{inp('season_months')}</Field>
          <Field label="Modes de paiement (séparés par des virgules)">{inp('payment_methods')}</Field><Field label="Préfixe des reçus">{inp('receipt_prefix')}</Field>
          <Field label="Caisse ou compte par défaut"><Select disabled={!admin} value={v.account_id ?? ''} onChange={(x) => setV({ ...v, account_id: x })} options={S.accounts.map((a: any) => ({ value: a.id, label: a.name }))} /></Field>
          <div className="sm:col-span-3"><div className="mb-1 font-medium">Horaires des entraînements</div>
            {(v.schedule ?? []).map((x: any, i: number) => <div key={i} className="mb-1 flex flex-wrap items-center gap-2">
              <div className="w-36"><select disabled={!admin} className={inputCls} value={x.jour} onChange={(e) => { const s = [...v.schedule]; s[i] = { ...x, jour: Number(e.target.value) }; setV({ ...v, schedule: s }); }}>{DAYS.slice(1).map((d, k) => <option key={d} value={k + 1}>{d}</option>)}</select></div>
              <div className="w-32"><input disabled={!admin} type="time" className={inputCls} value={x.debut} onChange={(e) => { const s = [...v.schedule]; s[i] = { ...x, debut: e.target.value }; setV({ ...v, schedule: s }); }} /></div>–
              <div className="w-32"><input disabled={!admin} type="time" className={inputCls} value={x.fin} onChange={(e) => { const s = [...v.schedule]; s[i] = { ...x, fin: e.target.value }; setV({ ...v, schedule: s }); }} /></div>
              {admin && <button className="text-xs text-red-700 underline" onClick={() => setV({ ...v, schedule: v.schedule.filter((_: any, k: number) => k !== i) })}>Retirer</button>}</div>)}
            {admin && <button className="text-xs text-brand-700 underline" onClick={() => setV({ ...v, schedule: [...(v.schedule ?? []), { jour: 6, debut: '09:00', fin: '12:00' }] })}>Ajouter un créneau</button>}
          </div>
          <Field label="Modèle de rappel aux parents" help="Variables : {parent}, {montant}, {enfants}, {detail}, {club}" className="sm:col-span-3"><textarea disabled={!admin} rows={5} className={inputCls} value={v.reminder_text} onChange={(e) => setV({ ...v, reminder_text: e.target.value })} /></Field>
        </div>
      </Card>
      <Card title="Frais et échéances" pad={false}>
        <table className="min-w-full text-sm"><thead className="bg-stone-50 text-left text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-1.5">Frais</th><th className="px-2">Montant</th><th className="px-2">Échéance</th><th className="px-2">Obligatoire</th><th className="px-2">Actif</th><th className="px-2">Catégorie de recette</th></tr></thead>
          <tbody className="divide-y divide-stone-100">{fees.map((f, i) => <tr key={f.id}>
            <td className="px-3 py-1"><input disabled={!admin} className={inputCls} value={f.label} onChange={(e) => { const x = [...fees]; x[i] = { ...f, label: e.target.value }; setFees(x); }} /></td>
            <td className="w-32 px-2"><input disabled={!admin} inputMode="decimal" className={inputCls} defaultValue={centsToInput(f.amount_cents)} onBlur={(e) => { const c = parseMad(e.target.value); if (c != null && !Number.isNaN(c)) { const x = [...fees]; x[i] = { ...f, amount_cents: c }; setFees(x); } }} /></td>
            <td className="px-2"><select disabled={!admin} className={inputCls} value={f.periodicity} onChange={(e) => { const x = [...fees]; x[i] = { ...f, periodicity: e.target.value }; setFees(x); }}>{Object.entries(PERIODICITY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
            <td className="px-2 text-center"><input disabled={!admin} type="checkbox" checked={f.mandatory} onChange={(e) => { const x = [...fees]; x[i] = { ...f, mandatory: e.target.checked }; setFees(x); }} /></td>
            <td className="px-2 text-center"><input disabled={!admin} type="checkbox" checked={f.active} onChange={(e) => { const x = [...fees]; x[i] = { ...f, active: e.target.checked }; setFees(x); }} /></td>
            <td className="px-2 text-xs text-ink-500">{f.category_name}</td></tr>)}</tbody></table>
        <p className="px-3 py-2 text-xs text-ink-500">Licence et assurance : recettes de l’école ; ce qui est reversé à la ligue et à l’assureur se saisit en dépense (catégorie « École – Licences et assurances reversées »). Un changement de tarif ne modifie pas les échéances déjà créées.</p>
      </Card>
      {admin && <Button variant="primary" onClick={save}>Enregistrer les paramètres</Button>}
      <Card title="Protection des données (loi 09-08)">
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-700">
          <li>Seules les données nécessaires sont enregistrées : le numéro de la pièce d’identité des parents ne l’est pas.</li>
          <li>Le consentement du représentant légal (date) et l’autorisation de droit à l’image se saisissent dans la fiche famille.</li>
          <li>Le certificat médical et les annotations de santé ne sont visibles que des personnes habilitées (données médicales).</li>
          <li>Les éducateurs ne voient ni les coordonnées des familles ni leur situation financière.</li>
          <li>Chaque consultation de pièce, modification, export ou suppression est inscrite au journal d’audit ; « Exporter ses données » répond au droit d’accès d’une famille.</li>
          <li>À faire par le club : déclaration ou demande d’autorisation auprès de la CNDP, et durée de conservation des dossiers après le départ de l’enfant.</li>
        </ul>
      </Card>
    </div>
  );
}
