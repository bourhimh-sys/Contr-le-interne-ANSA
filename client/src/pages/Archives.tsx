// Archives et comptes rendus : documents, décisions et actions, recherche sourcée, suivi dans le temps.
// Tout élément extrait automatiquement reste « à confirmer » jusqu'à vérification ; chaque élément cite son passage et sa page.
import { ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { useDelete, DeleteLink } from '../lib/deletion';
import { useRef_ } from '../lib/refs';
import { Badge, Button, Card, Empty, Field, Modal, PageHeader, Select, Spinner, Stat, Tabs, inputCls, useConfirm, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { dfr, dtfr, mad, parseMad, centsToInput } from '../lib/format';

const KIND: Record<string, { label: string; plural: string; tone: 'info' | 'good' | 'warn' | 'bad' | 'neutral' }> = {
  decision: { label: 'Décision', plural: 'Décisions', tone: 'info' }, action: { label: 'Action', plural: 'Actions à mener', tone: 'good' },
  probleme: { label: 'Problème', plural: 'Problèmes signalés', tone: 'warn' }, risque: { label: 'Risque', plural: 'Risques', tone: 'bad' },
  proposition: { label: 'Proposition', plural: 'Propositions et pistes (non décisionnelles)', tone: 'neutral' },
};
const STATUS: Record<string, string> = { a_confirmer: 'À confirmer', validee: 'Validée', en_cours: 'En cours', realisee: 'Réalisée', reportee: 'Reportée', annulee: 'Annulée', a_faire: 'À faire' };
const LEVEL: Record<string, string> = { interne: 'Interne', comite: 'Comité', restreint: 'Restreint', confidentiel: 'Confidentiel' };
const FOLLOW: Record<string, string> = { mentionnee: 'Mentionnée', realisee_declaree: 'Déclarée réalisée', modifiee: 'Modifiée', annulee: 'Déclarée annulée', reportee: 'Déclarée reportée', en_cours_declaree: 'Déclarée en cours', contradiction: 'Contradiction' };
const TARGET: Record<string, string> = { expense: 'Dépense', revenue: 'Recette', contract: 'Contrat', budget_category: 'Catégorie budgétaire', kpi: 'KPI', action: 'Plan d’action' };
const NR = <span className="italic text-ink-400">Non renseigné</span>;
const src = (r: any) => `${r.document_title ?? ''}${r.meeting_date ? ` — réunion du ${dfr(r.meeting_date)}` : ' — date non renseignée'}${r.page ? `, page ${r.page}` : ''}`;

export default function Archives() {
  const { id } = useParams();
  if (id) return <DocumentView id={Number(id)} />;
  return <Home />;
}

function Home() {
  const [sp, setSp] = useSearchParams(); const tab = sp.get('onglet') ?? 'documents';
  const meta = useLoad(() => api.get('/archives/meta'), []);
  return (
    <>
      <PageHeader title="Archives et comptes rendus" subtitle="Procès-verbaux et comptes rendus archivés ; décisions et actions extraites avec la référence exacte du document, vérifiées par un utilisateur avant d’être prises en compte." />
      <Tabs value={tab} onChange={(v) => setSp({ onglet: v })} tabs={[{ value: 'documents', label: 'Documents' }, { value: 'decisions', label: 'Décisions et actions' }, { value: 'recherche', label: 'Recherche' }, { value: 'suivi', label: 'Suivi dans le temps' }]} />
      {!meta.data ? <Spinner /> : tab === 'documents' ? <Documents meta={meta.data} /> : tab === 'decisions' ? <Decisions meta={meta.data} /> : tab === 'recherche' ? <Search /> : <Followups />}
    </>
  );
}

// ------------------------------------------------------------------ Documents
function Documents({ meta }: { meta: any }) {
  const { can } = useApp(); const nav = useNavigate(); const confirm = useConfirm(); const toast = useToast();
  const [f, setF] = useState<any>({}); const [upload, setUpload] = useState(false);
  const list = useLoad(() => api.get('/archives/documents' + qs(f)), [JSON.stringify(f)]);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Field label="Titre" className="w-56"><input className={inputCls} value={f.q ?? ''} onChange={(e) => setF({ ...f, q: e.target.value })} /></Field>
        <Field label="Type de réunion" className="w-48"><Select value={f.meeting_type ?? ''} onChange={(v) => setF({ ...f, meeting_type: v })} placeholder="Tous" options={Object.entries(meta.meeting_types).map(([k, v]) => ({ value: k, label: v as string }))} /></Field>
        <Field label="Du" className="w-40"><input type="date" className={inputCls} value={f.from ?? ''} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="Au" className="w-40"><input type="date" className={inputCls} value={f.to ?? ''} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        <span className="flex-1" />
        {can('archives.import') && <Button variant="primary" onClick={() => setUpload(true)}>Archiver un compte rendu</Button>}
      </div>
      {list.loading ? <Spinner /> : !list.data?.length ? <Empty>Aucun document archivé (ou aucun document accessible avec votre rôle).</Empty> :
        <DataTable rows={list.data} initialSort={{ key: 'meeting_date', dir: -1 }} onRowClick={(r) => nav(`/archives/${r.id}`)} columns={[
          { key: 'meeting_date', label: 'Réunion du', render: (r) => (r.meeting_date ? dfr(r.meeting_date) : NR), className: 'whitespace-nowrap' },
          { key: 'title', label: 'Titre', render: (r) => <span className="font-medium">{r.title}</span> },
          { key: 'meeting_type', label: 'Type', hideOnMobile: true, render: (r) => (r.meeting_type ? meta.meeting_types[r.meeting_type] : NR) },
          { key: 'decisions', label: 'Décisions', className: 'text-right' }, { key: 'actions', label: 'Actions', className: 'text-right', hideOnMobile: true },
          { key: 'a_valider', label: 'À vérifier', render: (r) => (r.a_valider ? <Badge tone="warn">{r.a_valider}</Badge> : <Badge tone="good">0</Badge>) },
          { key: 'confidentiality', label: 'Accès', hideOnMobile: true, render: (r) => <Badge tone={r.confidentiality === 'interne' ? 'neutral' : 'bad'}>{LEVEL[r.confidentiality]}</Badge> },
          { key: 'processing_status', label: 'Statut', render: (r) => <Badge tone={r.processing_status === 'valide' ? 'good' : r.processing_status === 'illisible' ? 'bad' : 'info'}>{r.processing_status === 'valide' ? 'Fiche vérifiée' : r.processing_status === 'illisible' ? 'Illisible' : 'En révision'}</Badge> },
        ]} />}
      {upload && <UploadDoc meta={meta} onClose={() => setUpload(false)} onDone={(id) => nav(`/archives/${id}`)} />}
    </>
  );
}

function UploadDoc({ meta, onClose, onDone }: { meta: any; onClose: () => void; onDone: (id: number) => void }) {
  const [file, setFile] = useState<File | null>(null); const [v, setV] = useState<any>({ confidentiality: 'interne' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [dup, setDup] = useState<any[] | null>(null);
  const send = async (allow = false) => {
    if (!file) return setErr('Choisissez un fichier.');
    setBusy(true); setErr(null);
    try {
      const fd = new FormData(); fd.append('file', file);
      for (const [k, x] of Object.entries(v)) if (x) fd.append(k, String(x)); if (allow) fd.append('allow_duplicate', '1');
      onDone((await api.post('/archives/documents', fd)).id);
    } catch (e) { if (e instanceof ApiError && e.details?.code === 'doublon') setDup(e.details.documents); else setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Archiver un compte rendu" footer={<><Button onClick={onClose}>Fermer</Button><Button variant="primary" disabled={busy || !file} onClick={() => send()}>{busy ? 'Lecture et analyse…' : 'Archiver et analyser'}</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-ink-600">Formats : PDF (texte ou scanné — lu par OCR{meta.ocr_available ? '' : ', non disponible sur cette installation'}), Word (.docx), texte (.txt). Les champs laissés vides seront lus dans le document lorsque c’est possible, sinon affichés « Non renseigné ».</p>
        <Field label="Fichier *"><input type="file" accept=".pdf,.docx,.txt,.md" className="block w-full text-sm" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setDup(null); }} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Titre"><input className={inputCls} value={v.title ?? ''} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="Lu dans le document si vide" /></Field>
          <Field label="Type de réunion"><Select value={v.meeting_type ?? ''} onChange={(x) => setV({ ...v, meeting_type: x })} placeholder="Détecté si possible" options={Object.entries(meta.meeting_types).map(([k, l]) => ({ value: k, label: l as string }))} /></Field>
          <Field label="Date de la réunion"><input type="date" className={inputCls} value={v.meeting_date ?? ''} onChange={(e) => setV({ ...v, meeting_date: e.target.value })} /></Field>
          <Field label="Service"><input className={inputCls} value={v.service ?? ''} onChange={(e) => setV({ ...v, service: e.target.value })} /></Field>
          <Field label="Confidentialité" className="sm:col-span-2"><Select value={v.confidentiality} onChange={(x) => setV({ ...v, confidentiality: x })} options={meta.levels.filter((l: any) => l.allowed).map((l: any) => ({ value: l.value, label: l.label }))} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!v.force_ocr} onChange={(e) => setV({ ...v, force_ocr: e.target.checked ? '1' : '' })} /> Forcer l’OCR (PDF dont le texte est inexploitable)</label>
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
        {dup && <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Ce fichier est déjà archivé ({dup.map((d) => <Link key={d.id} className="underline" to={`/archives/${d.id}`}>document n°{d.id}</Link>)}). <Button size="sm" className="ml-2" onClick={() => send(true)}>Archiver une seconde copie</Button></div>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Fiche document
function DocumentView({ id }: { id: number }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm(); const nav = useNavigate(); const { del: delDoc } = useDelete();
  const d = useLoad(() => api.get(`/archives/documents/${id}`), [id]);
  const meta = useLoad(() => api.get('/archives/meta'), []);
  const [edit, setEdit] = useState(false); const [file, setFile] = useState<string | null>(null); const [addItem, setAddItem] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    fetch(`/api/archives/documents/${id}/file`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b) { url = URL.createObjectURL(b); setFile(url); } });
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [id]);
  if (d.error) return <div className="text-sm text-red-800">{errorText(d.error)}</div>;
  if (!d.data || !meta.data) return <Spinner />;
  const doc = d.data; const M = meta.data;
  const editable = can('archives.edit');
  const groups = ['decision', 'action', 'probleme', 'risque', 'proposition'];
  const isPdf = doc.mime === 'application/pdf';
  return (
    <>
      <PageHeader title={doc.title} subtitle={<span className="flex flex-wrap items-center gap-2"><Badge tone={doc.confidentiality === 'interne' ? 'neutral' : 'bad'}>{M.levels.find((l: any) => l.value === doc.confidentiality)?.label}</Badge>
        <span>{doc.filename} · lu par {doc.method === 'ocr' ? 'OCR' : doc.method === 'docx' ? 'Word' : doc.method === 'txt' ? 'texte brut' : 'texte du PDF'}{doc.quality != null && doc.method === 'ocr' ? ` (confiance ${Math.round(doc.quality * 100)} %)` : ''} · archivé le {dtfr(doc.created_at)} par {doc.created_by_name ?? '—'}</span>
        {doc.validated_at && <span>· fiche vérifiée le {dtfr(doc.validated_at)} par {doc.validated_by_name}</span>}</span>}
        actions={<><Link to="/archives" className="text-sm text-brand-700 hover:underline">← Archives</Link>{editable && <><Button size="sm" onClick={() => setEdit(true)}>Corriger la fiche</Button>
          {doc.processing_status !== 'valide' && <Button size="sm" variant="primary" onClick={async () => { await api.post(`/archives/documents/${id}/validate`); toast('Fiche marquée comme vérifiée.'); d.reload(); }}>Marquer la fiche comme vérifiée</Button>}
          <Button size="sm" variant="ghost" onClick={async () => { if (!(await confirm({ title: 'Relancer l’analyse', message: 'Les éléments non encore vérifiés seront recalculés ; les éléments confirmés, corrigés ou rejetés sont conservés.' })).ok) return; const r = await api.post(`/archives/documents/${id}/reanalyze`, {}); toast(`${r.items} élément(s) proposé(s).`); d.reload(); }}>Relancer l’analyse</Button>
          <Button size="sm" variant="ghost" className="text-red-700" onClick={async () => { if (await delDoc('meeting_documents', doc.id)) nav('/archives'); }}>Supprimer</Button></>}</>} />
      {doc.warnings?.length > 0 && <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{doc.warnings.map((w: string) => <div key={w}>⚠ {w}</div>)}</div>}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="space-y-4 xl:sticky xl:top-4 xl:self-start">
          <Card title="Fiche du document">
            <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
              {([['Type de réunion', doc.meeting_type ? M.meeting_types[doc.meeting_type] : null, 'meeting_type'], ['Date', doc.meeting_date ? dfr(doc.meeting_date) : null, 'meeting_date'], ['Participants', doc.participants?.length ? doc.participants.join(', ') : null, 'participants'],
                ['Service', doc.service, 'service'], ['Auteur / secrétaire', doc.author, 'author'], ['Mots-clés', doc.keywords?.join(', ') || null, ''], ['Thèmes', doc.themes?.join(', ') || null, '']] as [string, any, string][]).map(([l, v, k]) => (
                <div key={l} className="contents"><dt className="text-ink-500">{l}</dt><dd>{v ?? NR}{k && doc.metadata_prov?.[k] && <span className="ml-1 text-[11px] italic text-ink-400" title={doc.metadata_prov[k].passage}>(lu{doc.metadata_prov[k].page ? ` p.${doc.metadata_prov[k].page}` : ''})</span>}</dd></div>
              ))}
            </dl>
          </Card>
          {doc.summary && <Card title={doc.summary.label}>
            <p className="mb-2 text-xs text-ink-500">Extraits repris tels quels du document (aucune reformulation) : {Object.entries(doc.summary.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${KIND[k].label.toLowerCase()}${(n as number) > 1 ? 's' : ''}`).join(', ') || 'aucun élément détecté'}.</p>
            <ul className="space-y-1 text-sm">{doc.summary.points.map((p: any, i: number) => <li key={i}><Badge tone={KIND[p.kind].tone}>{KIND[p.kind].label}</Badge> {p.text}{p.page ? <span className="text-[11px] text-ink-400"> (p.{p.page})</span> : null}</li>)}</ul>
          </Card>}
          <Card title="Document original" pad={false} actions={file && <a href={file} target="_blank" rel="noreferrer" className="text-xs text-brand-700 hover:underline">Ouvrir dans un onglet</a>}>
            {!file ? <Spinner /> : isPdf ? <iframe title="Document original" src={file} className="h-[60vh] w-full rounded-b-lg" /> :
              <div className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap px-4 py-3 text-sm">{(doc.pages ?? []).map((p: any) => p.text).join('\n\n')}</div>}
          </Card>
        </div>
        <div className="min-w-0 space-y-4">
          <p className="text-xs text-ink-500">Éléments détectés automatiquement par des règles de lecture : chacun cite le passage exact. Rien n’est pris en compte dans le suivi et les tableaux de bord tant qu’il n’est pas <strong>confirmé</strong>. Une proposition ou une discussion n’est jamais transformée en décision.</p>
          {editable && <Button size="sm" onClick={() => setAddItem(true)}>Ajouter un élément oublié</Button>}
          {groups.map((g) => {
            const list = doc.items.filter((i: any) => i.kind === g);
            if (!list.length) return null;
            return <Card key={g} title={`${KIND[g].plural} (${list.length})`} pad={false}><ul className="divide-y divide-stone-100">{list.map((it: any) => <ItemRow key={it.id} it={it} editable={editable} onChange={d.reload} />)}</ul></Card>;
          })}
          {!doc.items.length && <Empty>Aucune décision, action ou problème détecté. Vérifiez le document ; vous pouvez ajouter les éléments manuellement.</Empty>}
          {doc.followups.length > 0 && <Card title="Suivi dans le temps" pad={false}><FollowupList rows={doc.followups} onChange={d.reload} /></Card>}
          {doc.accesses && <Card title="Derniers accès au document" pad={false}><ul className="max-h-48 divide-y divide-stone-100 overflow-y-auto text-xs">{doc.accesses.map((a: any, i: number) => <li key={i} className="px-3 py-1">{dtfr(a.at)} · {a.full_name} · {a.action}</li>)}</ul></Card>}
        </div>
      </div>
      {edit && <EditDoc doc={doc} meta={M} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); d.reload(); }} />}
      {addItem && <ItemForm docId={id} onClose={() => setAddItem(false)} onSaved={() => { setAddItem(false); d.reload(); }} />}
    </>
  );
}

function EditDoc({ doc, meta, onClose, onSaved }: { doc: any; meta: any; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<any>({ title: doc.title, meeting_type: doc.meeting_type ?? '', meeting_date: doc.meeting_date ?? '', participants: (doc.participants ?? []).join(', '), service: doc.service ?? '', author: doc.author ?? '', confidentiality: doc.confidentiality, allowed_roles: doc.allowed_roles ?? [], reason: '' });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      await api.put(`/archives/documents/${doc.id}`, { ...v, meeting_type: v.meeting_type || null, meeting_date: v.meeting_date || null, service: v.service || null, author: v.author || null, reason: v.reason || null,
        participants: v.participants.split(',').map((x: string) => x.trim()).filter(Boolean) });
      onSaved();
    } catch (e) { setErr(errorText(e)); }
  };
  const changed = v.confidentiality !== doc.confidentiality || JSON.stringify(v.allowed_roles) !== JSON.stringify(doc.allowed_roles ?? []);
  return (
    <Modal open wide onClose={onClose} title="Corriger la fiche du document" footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" onClick={save}>Enregistrer</Button></>}>
      {err && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Titre" className="sm:col-span-2"><input className={inputCls} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
        <Field label="Type de réunion"><Select value={v.meeting_type} onChange={(x) => setV({ ...v, meeting_type: x })} placeholder="Non renseigné" options={Object.entries(meta.meeting_types).map(([k, l]) => ({ value: k, label: l as string }))} /></Field>
        <Field label="Date"><input type="date" className={inputCls} value={v.meeting_date} onChange={(e) => setV({ ...v, meeting_date: e.target.value })} /></Field>
        <Field label="Participants (séparés par des virgules)" className="sm:col-span-2"><input className={inputCls} value={v.participants} onChange={(e) => setV({ ...v, participants: e.target.value })} /></Field>
        <Field label="Service"><input className={inputCls} value={v.service} onChange={(e) => setV({ ...v, service: e.target.value })} /></Field>
        <Field label="Auteur / secrétaire"><input className={inputCls} value={v.author} onChange={(e) => setV({ ...v, author: e.target.value })} /></Field>
        <Field label="Confidentialité"><Select value={v.confidentiality} onChange={(x) => setV({ ...v, confidentiality: x })} options={meta.levels.filter((l: any) => l.allowed).map((l: any) => ({ value: l.value, label: l.label }))} /></Field>
        <Field label="Limiter à certains rôles (facultatif)">
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">{Object.entries(meta.roles).map(([k, l]) => <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={v.allowed_roles.includes(k)} onChange={(e) => setV({ ...v, allowed_roles: e.target.checked ? [...v.allowed_roles, k] : v.allowed_roles.filter((x: string) => x !== k) })} />{l as string}</label>)}</div>
        </Field>
        {changed && <Field label="Motif du changement d’accès (obligatoire)" className="sm:col-span-2"><input className={inputCls} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Élément (décision, action…)
function ItemRow({ it, editable, onChange, showDoc }: { it: any; editable: boolean; onChange: () => void; showDoc?: boolean }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const [edit, setEdit] = useState(false); const [plan, setPlan] = useState(false); const [link, setLink] = useState(false); const [hist, setHist] = useState<any[] | null>(null);
  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); toast(msg); onChange(); } catch (e) { toast(errorText(e), 'bad'); } };
  const proposed = it.links?.filter((l: any) => l.status === 'propose') ?? []; const confirmed = it.links?.filter((l: any) => l.status === 'confirme') ?? [];
  return (
    <li className={cx('px-3 py-2.5 text-sm', it.validation_status === 'rejete' && 'opacity-50')}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={KIND[it.kind].tone}>{KIND[it.kind].label}</Badge>
        {it.validation_status === 'propose' ? <Badge tone="warn">À confirmer · détecté automatiquement ({Math.round(Number(it.confidence ?? 0) * 100)} %)</Badge> : it.validation_status === 'confirme' ? <Badge tone="good">Confirmé{it.validated_by_name ? ` par ${it.validated_by_name}` : ''}</Badge> : <Badge tone="neutral">Rejeté</Badge>}
        {it.status && it.status !== 'a_confirmer' && <Badge tone={it.status === 'realisee' ? 'good' : it.status === 'annulee' ? 'neutral' : 'info'}>{STATUS[it.status]}</Badge>}
        {it.overdue && <Badge tone="bad">En retard</Badge>}{it.financial_impact && <Badge tone="info">Impact financier{it.amount_cents != null ? ` : ${mad(it.amount_cents)}` : ''}</Badge>}{it.needs_committee && <Badge tone="warn">Validation du comité requise</Badge>}
      </div>
      <p className="mt-1 text-ink-900">{it.text}</p>
      {it.text !== it.source_passage && <p className="mt-0.5 text-xs italic text-ink-500">Passage : « {it.source_passage} »</p>}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-ink-600">
        {showDoc && <Link className="text-brand-700 hover:underline" to={`/archives/${it.document_id}`}>{src(it)}</Link>}
        {!showDoc && <span>Source : {it.page ? `page ${it.page}` : 'document Word / texte (sans pagination)'}</span>}
        {['decision', 'action'].includes(it.kind) && <><span>Responsable : {it.responsible ?? NR}</span><span>Échéance : {it.due_date ? dfr(it.due_date) : it.due_text ? `« ${it.due_text} » (à préciser)` : NR}</span></>}
        {it.priority && <span>Priorité : {it.priority}</span>}{it.theme && <span>Thème : {it.theme}</span>}
      </div>
      {it.follow_up_comment && <p className="mt-1 text-xs text-ink-600">Suivi : {it.follow_up_comment}</p>}
      {confirmed.length > 0 && <div className="mt-1 text-xs text-emerald-800">Relié à : {confirmed.map((l: any) => `${TARGET[l.target_type]} « ${l.target_label} »`).join(' ; ')}</div>}
      {proposed.length > 0 && it.validation_status !== 'rejete' && <div className="mt-1 space-y-0.5 text-xs">{proposed.map((l: any) => (
        <div key={l.id} className="flex flex-wrap items-center gap-2 text-ink-600">Lien proposé : {TARGET[l.target_type]} « {l.target_label} » <span className="text-ink-400">({l.reason})</span>
          {editable && <><button className="text-brand-700 hover:underline" onClick={() => act(() => api.post(`/archives/links/${l.id}/confirm`), 'Lien confirmé (aucune donnée financière modifiée).')}>Confirmer</button><button className="text-ink-500 hover:underline" onClick={() => act(() => api.post(`/archives/links/${l.id}/reject`), 'Lien écarté.')}>Écarter</button></>}</div>))}</div>}
      <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
        {editable && it.validation_status !== 'confirme' && <button className="font-medium text-brand-700 hover:underline" onClick={() => act(() => api.post(`/archives/items/${it.id}/confirm`), 'Élément confirmé.')}>Confirmer</button>}
        {editable && it.validation_status !== 'rejete' && <button className="text-ink-600 hover:underline" onClick={async () => { const r = await confirm({ title: 'Rejeter cet élément', message: 'Par exemple : mauvaise lecture, simple discussion, doublon.', reason: 'required', danger: true }); if (r.ok) act(() => api.post(`/archives/items/${it.id}/reject`, { comment: r.reason }), 'Élément rejeté.'); }}>Rejeter</button>}
        {editable && <button className="text-ink-600 hover:underline" onClick={() => setEdit(true)}>Corriger / mettre à jour</button>}
        {editable && <button className="text-ink-600 hover:underline" onClick={() => setLink(true)}>Relier…</button>}
        {editable && <DeleteLink entity="meeting_items" id={it.id} onDone={onChange} />}
        {editable && can('governance.write') && it.validation_status === 'confirme' && !it.action_id && ['decision', 'action'].includes(it.kind) && <button className="text-ink-600 hover:underline" onClick={() => setPlan(true)}>Créer un plan d’action</button>}
        {it.action_id && <Link className="text-brand-700 hover:underline" to="/gouvernance">Plan d’action n°{it.action_id}</Link>}
        {it.proof_attachment_id && <a className="text-brand-700 hover:underline" href={`/api/archives/items/${it.id}/proof`}>Justificatif</a>}
        {editable && <label className="cursor-pointer text-ink-600 hover:underline">Joindre un justificatif<input type="file" accept=".pdf,.jpg,.jpeg,.png" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const fd = new FormData(); fd.append('file', f); act(() => api.post(`/archives/items/${it.id}/proof`, fd), 'Justificatif joint.'); }} /></label>}
        <button className="text-ink-500 hover:underline" onClick={async () => setHist(hist ? null : await api.get(`/archives/items/${it.id}/history`))}>{hist ? 'Masquer l’historique' : 'Historique'}</button>
      </div>
      {hist && <ul className="mt-1 rounded bg-stone-50 px-2 py-1 text-[11px] text-ink-600">{hist.length ? hist.map((h) => <li key={h.id}>{dtfr(h.at)} · {h.user_name} · {h.action}{h.after ? ` : ${Object.entries(h.after).map(([k, v]) => `${k} → ${v ?? '—'}`).join(', ')}` : ''}{h.comment ? ` (« ${h.comment} »)` : ''}</li>) : <li>Aucune modification.</li>}</ul>}
      {edit && <ItemForm item={it} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onChange(); }} />}
      {plan && <PlanForm it={it} onClose={() => setPlan(false)} onSaved={() => { setPlan(false); onChange(); }} />}
      {link && <LinkForm it={it} onClose={() => setLink(false)} onSaved={() => { setLink(false); onChange(); }} />}
    </li>
  );
}

function ItemForm({ item, docId, onClose, onSaved }: { item?: any; docId?: number; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<any>(item ? { ...item, amount: centsToInput(item.amount_cents), due_date: item.due_date ?? '' } : { kind: 'decision', text: '', source_passage: '', status: '', due_date: '' });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    const body: any = { kind: v.kind, text: v.text, status: v.status || null, responsible: v.responsible || null, due_date: v.due_date || null, priority: v.priority || null, theme: v.theme || null, service: v.service || null,
      needs_committee: !!v.needs_committee, financial_impact: !!v.financial_impact, amount_cents: v.amount ? parseMad(v.amount) : null, follow_up_comment: v.follow_up_comment || null, comment: v.comment || null };
    try { if (item) await api.put(`/archives/items/${item.id}`, body); else await api.post(`/archives/documents/${docId}/items`, { ...body, source_passage: v.source_passage, page: v.page ? Number(v.page) : null }); onSaved(); } catch (e) { setErr(errorText(e)); }
  };
  return (
    <Modal open wide onClose={onClose} title={item ? 'Corriger ou mettre à jour l’élément' : 'Ajouter un élément'} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" onClick={save}>Enregistrer</Button></>}>
      {err && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Type"><Select value={v.kind} onChange={(x) => setV({ ...v, kind: x })} options={Object.entries(KIND).map(([k, x]) => ({ value: k, label: x.label }))} /></Field>
        <Field label="Statut"><Select value={v.status ?? ''} onChange={(x) => setV({ ...v, status: x })} placeholder="—" options={Object.entries(STATUS).map(([k, l]) => ({ value: k, label: l }))} /></Field>
        <Field label="Formulation" className="sm:col-span-2"><textarea rows={3} className={inputCls} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} /></Field>
        {!item && <><Field label="Passage exact du document *" className="sm:col-span-2" help="Copiez le passage qui justifie l’élément."><textarea rows={2} className={inputCls} value={v.source_passage} onChange={(e) => setV({ ...v, source_passage: e.target.value })} /></Field>
          <Field label="Page"><input inputMode="numeric" className={inputCls} value={v.page ?? ''} onChange={(e) => setV({ ...v, page: e.target.value.replace(/\D/g, '') })} /></Field></>}
        <Field label="Responsable" help="Seulement s’il est connu."><input className={inputCls} value={v.responsible ?? ''} onChange={(e) => setV({ ...v, responsible: e.target.value })} /></Field>
        <Field label="Échéance"><input type="date" className={inputCls} value={v.due_date} onChange={(e) => setV({ ...v, due_date: e.target.value })} /></Field>
        <Field label="Priorité"><Select value={v.priority ?? ''} onChange={(x) => setV({ ...v, priority: x })} placeholder="—" options={[{ value: 'haute', label: 'Haute' }, { value: 'moyenne', label: 'Moyenne' }, { value: 'basse', label: 'Basse' }]} /></Field>
        <Field label="Thème"><input className={inputCls} value={v.theme ?? ''} onChange={(e) => setV({ ...v, theme: e.target.value })} /></Field>
        <Field label="Service"><input className={inputCls} value={v.service ?? ''} onChange={(e) => setV({ ...v, service: e.target.value })} /></Field>
        <Field label="Montant mentionné (MAD)"><input className={inputCls} value={v.amount ?? ''} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!v.financial_impact} onChange={(e) => setV({ ...v, financial_impact: e.target.checked })} /> Impact financier</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!v.needs_committee} onChange={(e) => setV({ ...v, needs_committee: e.target.checked })} /> Nécessite une validation du comité</label>
        <Field label="Commentaire de suivi" className="sm:col-span-2"><textarea rows={2} className={inputCls} value={v.follow_up_comment ?? ''} onChange={(e) => setV({ ...v, follow_up_comment: e.target.value })} /></Field>
        {item && <Field label="Motif de la modification (historique)" className="sm:col-span-2"><input className={inputCls} value={v.comment ?? ''} onChange={(e) => setV({ ...v, comment: e.target.value })} /></Field>}
      </div>
    </Modal>
  );
}

function PlanForm({ it, onClose, onSaved }: { it: any; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<any>({ title: it.text.slice(0, 180), responsible: it.responsible ?? '', due_date: it.due_date ?? '', budget: centsToInput(it.amount_cents) });
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal open onClose={onClose} title="Créer un plan d’action" footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" onClick={async () => { try { await api.post(`/archives/items/${it.id}/create-action`, { title: v.title, responsible: v.responsible, due_date: v.due_date, budget_cents: v.budget ? parseMad(v.budget) : null }); onSaved(); } catch (e) { setErr(errorText(e)); } }}>Créer</Button></>}>
      <p className="mb-3 text-sm text-ink-600">Le plan d’action est ajouté au module Gouvernance, avec la référence du compte rendu. Le responsable et l’échéance sont à saisir s’ils ne figurent pas dans le document.</p>
      {err && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
      <div className="space-y-3">
        <Field label="Intitulé *"><input className={inputCls} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
        <Field label="Responsable *"><input className={inputCls} value={v.responsible} onChange={(e) => setV({ ...v, responsible: e.target.value })} /></Field>
        <Field label="Échéance *"><input type="date" className={inputCls} value={v.due_date} onChange={(e) => setV({ ...v, due_date: e.target.value })} /></Field>
        <Field label="Budget prévu (MAD)" help="Information du plan d’action : aucune dépense n’est créée."><input className={inputCls} value={v.budget} onChange={(e) => setV({ ...v, budget: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function LinkForm({ it, onClose, onSaved }: { it: any; onClose: () => void; onSaved: () => void }) {
  const { can } = useApp();
  const [type, setType] = useState('kpi'); const [target, setTarget] = useState('');
  const kpis = useRef_(can('kpi.read') ? '/archives/kpi-options' : null); const contracts = useRef_(can('contracts.read') ? '/contracts' : null); const cats = useRef_(can('finance.read') ? '/categories' : null);
  const actions = useLoad(() => (can('governance.read') ? api.get('/actions') : Promise.resolve([])), []);
  const expenses = useLoad(() => (can('finance.read') ? api.get('/expenses') : Promise.resolve([])), []);
  const revenues = useLoad(() => (can('finance.read') ? api.get('/revenues') : Promise.resolve([])), []);
  const options: Record<string, { value: any; label: string }[]> = {
    kpi: kpis.map((k: any) => ({ value: k.id, label: `${k.code} — ${k.name}` })), contract: contracts.map((c: any) => ({ value: c.id, label: c.title })),
    budget_category: cats.map((c: any) => ({ value: c.id, label: `${c.kind === 'recette' ? 'Recettes' : 'Dépenses'} — ${c.name}` })),
    action: (actions.data ?? []).map((a: any) => ({ value: a.id, label: a.title })), expense: (Array.isArray(expenses.data) ? expenses.data : expenses.data?.rows ?? []).map((e: any) => ({ value: e.id, label: `${e.reference} — ${e.category_name ?? ''} ${e.third_party_name ?? ''}` })),
    revenue: (Array.isArray(revenues.data) ? revenues.data : revenues.data?.rows ?? []).map((e: any) => ({ value: e.id, label: `${e.reference} — ${e.category_name ?? ''} ${e.third_party_name ?? ''}` })),
  };
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal open onClose={onClose} title="Relier l’élément" footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!target} onClick={async () => { try { await api.post(`/archives/items/${it.id}/links`, { target_type: type, target_id: Number(target) }); onSaved(); } catch (e) { setErr(errorText(e)); } }}>Relier</Button></>}>
      <p className="mb-3 text-sm text-ink-600">Le lien sert au suivi et à la traçabilité. <strong>Aucune écriture comptable, facture, paiement ou recette n’est créé ni modifié.</strong></p>
      {err && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
      <div className="space-y-3">
        <Field label="Type"><Select value={type} onChange={(x) => { setType(x); setTarget(''); }} options={Object.entries(TARGET).filter(([k]) => ({ kpi: can('kpi.read'), contract: can('contracts.read'), action: can('governance.read') } as any)[k] ?? can('finance.read')).map(([k, l]) => ({ value: k, label: l }))} /></Field>
        <Field label="Élément"><Select value={target} onChange={setTarget} placeholder="Choisir" options={options[type] ?? []} /></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Décisions et actions (tableau de bord + registre)
function Decisions({ meta }: { meta: any }) {
  const { can } = useApp();
  const [f, setF] = useState<any>({ validation: '' });
  const dash = useLoad(() => api.get('/archives/dashboard' + qs(f)), [JSON.stringify(f)]);
  const reg = useLoad(() => api.get('/archives/register' + qs(f)), [JSON.stringify(f)]);
  const D = dash.data;
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Du" className="w-36"><input type="date" className={inputCls} value={f.from ?? ''} onChange={(e) => set('from', e.target.value)} /></Field>
        <Field label="Au" className="w-36"><input type="date" className={inputCls} value={f.to ?? ''} onChange={(e) => set('to', e.target.value)} /></Field>
        <Field label="Type de réunion" className="w-44"><Select value={f.meeting_type ?? ''} onChange={(v) => set('meeting_type', v)} placeholder="Tous" options={Object.entries(meta.meeting_types).map(([k, l]) => ({ value: k, label: l as string }))} /></Field>
        <Field label="Élément" className="w-36"><Select value={f.kind ?? ''} onChange={(v) => set('kind', v)} placeholder="Tous" options={Object.entries(KIND).map(([k, x]) => ({ value: k, label: x.label }))} /></Field>
        <Field label="Statut" className="w-36"><Select value={f.status ?? ''} onChange={(v) => set('status', v)} placeholder="Tous" options={Object.entries(STATUS).map(([k, l]) => ({ value: k, label: l }))} /></Field>
        <Field label="Vérification" className="w-36"><Select value={f.validation ?? ''} onChange={(v) => set('validation', v)} placeholder="Tous" options={[{ value: 'confirme', label: 'Confirmés' }, { value: 'propose', label: 'À confirmer' }]} /></Field>
        <Field label="Responsable" className="w-40"><input className={inputCls} value={f.responsible ?? ''} onChange={(e) => set('responsible', e.target.value)} /></Field>
        <Field label="Service" className="w-36"><input className={inputCls} value={f.service ?? ''} onChange={(e) => set('service', e.target.value)} /></Field>
        <Field label="Priorité" className="w-32"><Select value={f.priority ?? ''} onChange={(v) => set('priority', v)} placeholder="Toutes" options={[{ value: 'haute', label: 'Haute' }, { value: 'moyenne', label: 'Moyenne' }, { value: 'basse', label: 'Basse' }]} /></Field>
        {can('archives.export') && <a className="pb-2 text-sm text-brand-700 hover:underline" href={'/api/archives/export.xlsx' + qs(f)}>Exporter (Excel)</a>}
      </div>
      {D && <>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          <Stat label="Décisions (confirmées)" value={D.decisions_total} /><Stat label="À confirmer" value={D.a_confirmer} /><Stat label="Actions en cours" value={D.actions_en_cours} />
          <Stat label="Actions en retard" value={<span className={D.actions_en_retard ? 'text-red-700' : ''}>{D.actions_en_retard}</span>} /><Stat label="Actions réalisées" value={D.actions_realisees} />
          <Stat label="Sans responsable" value={D.sans_responsable} /><Stat label="Sans échéance" value={D.sans_echeance} /><Stat label="Impact financier" value={D.impact_financier} />
          <Stat label="Validation du comité requise" value={D.validation_comite} /><Stat label="Suivis à valider" value={D.suivis_a_valider} />
        </div>
        <p className="text-xs text-ink-500">{D.note}</p>
      </>}
      <Card title={`Registre (${reg.data?.length ?? '…'})`} pad={false}>
        {reg.loading ? <Spinner /> : !reg.data?.length ? <div className="p-4"><Empty>Aucun élément pour ces filtres.</Empty></div> : <ul className="divide-y divide-stone-100">{reg.data.map((it: any) => <ItemRow key={it.id} it={it} showDoc editable={can('archives.edit')} onChange={() => { reg.reload(); dash.reload(); }} />)}</ul>}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Recherche
const EXAMPLES = ['Quelles décisions ont été prises concernant le centre de formation ?', 'Quelles actions sont en retard ?', 'Quelles décisions financières ont été prises en 2026 ?', 'Quels sont les problèmes récurrents concernant les terrains ?', 'Quelles actions sont sans responsable ?', 'Que dit la dernière réunion sur le budget ?'];
function Search() {
  const [question, setQuestion] = useState(''); const [r, setR] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const run = async (qq = question) => { if (qq.trim().length < 3) return; setQuestion(qq); setBusy(true); setErr(null); try { setR(await api.post('/archives/search', { question: qq })); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); } };
  return (
    <div className="space-y-4">
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); run(); }} className="flex flex-col gap-2 sm:flex-row"><input className={inputCls} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Posez une question sur les comptes rendus archivés…" /><Button variant="primary" disabled={busy}>{busy ? 'Recherche…' : 'Rechercher'}</Button></form>
        <div className="mt-2 flex flex-wrap gap-1.5">{EXAMPLES.map((x) => <button key={x} className="rounded-full bg-stone-100 px-2.5 py-1 text-xs text-ink-600 hover:bg-stone-200" onClick={() => run(x)}>{x}</button>)}</div>
        <p className="mt-2 text-xs text-ink-500">Les réponses proviennent uniquement des documents archivés auxquels votre rôle donne accès, avec la référence du document, la date de réunion et la page. Rien n’est inventé.</p>
      </Card>
      {err && <div className="text-sm text-red-800">{err}</div>}
      {r && <>
        <div className={cx('rounded-md border px-3 py-2 text-sm', r.items.length + r.passages.length + r.recurring.length ? 'border-sky-200 bg-sky-50 text-sky-900' : 'border-amber-200 bg-amber-50 text-amber-900')}>{r.answer}<div className="mt-0.5 text-[11px] opacity-80">{r.method}</div></div>
        {r.recurring.length > 0 && <Card title="Problèmes relevés dans plusieurs réunions">{r.recurring.map((g: any, i: number) => <div key={i} className="mb-2 text-sm"><div className="font-medium">{g.occurrences} mentions</div><ul className="ml-4 list-disc">{g.items.map((x: any) => <li key={x.id}>« {x.text} » — <Link className="text-brand-700 hover:underline" to={`/archives/${x.document_id}`}>{src(x)}</Link></li>)}</ul></div>)}</Card>}
        {r.items.length > 0 && <Card title="Décisions, actions et problèmes correspondants" pad={false}><ul className="divide-y divide-stone-100">{r.items.map((it: any) => (
          <li key={it.id} className="px-3 py-2 text-sm"><div className="flex flex-wrap gap-1.5"><Badge tone={KIND[it.kind].tone}>{KIND[it.kind].label}</Badge>{it.validation_status === 'propose' && <Badge tone="warn">Non encore vérifié</Badge>}{it.status && <Badge tone="info">{STATUS[it.status]}</Badge>}{it.overdue && <Badge tone="bad">En retard</Badge>}</div>
            <p className="mt-1">« {it.source_passage} »</p><Link className="text-xs text-brand-700 hover:underline" to={`/archives/${it.document_id}`}>{src(it)}</Link></li>))}</ul></Card>}
        {r.passages.length > 0 && <Card title="Autres passages pertinents" pad={false}><ul className="divide-y divide-stone-100">{r.passages.map((p: any, i: number) => <li key={i} className="px-3 py-2 text-sm">« {p.text} » <div><Link className="text-xs text-brand-700 hover:underline" to={`/archives/${p.document_id}`}>{src(p)}</Link></div></li>)}</ul></Card>}
      </>}
    </div>
  );
}

// ------------------------------------------------------------------ Suivi
function Followups() {
  const [status, setStatus] = useState('a_valider');
  const list = useLoad(() => api.get('/archives/followups' + qs({ status })), [status]);
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-600">Quand un compte rendu ultérieur mentionne une décision ou une action antérieure, le rapprochement est proposé ici. Une action n’est jamais considérée comme réalisée parce qu’un document ne la mentionne plus : seul un passage explicite, confirmé par vous, met à jour son statut.</p>
      <Field label="Statut" className="w-48"><Select value={status} onChange={setStatus} placeholder="Tous" options={[{ value: 'a_valider', label: 'À valider' }, { value: 'confirme', label: 'Confirmés' }, { value: 'rejete', label: 'Écartés' }]} /></Field>
      {list.loading ? <Spinner /> : !list.data?.length ? <Empty>Aucun suivi {status === 'a_valider' ? 'à valider' : ''}.</Empty> : <Card pad={false}><FollowupList rows={list.data} onChange={list.reload} /></Card>}
    </div>
  );
}
function FollowupList({ rows, onChange }: { rows: any[]; onChange: () => void }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const decide = async (f: any, dec: 'confirm' | 'reject', apply = false) => {
    let comment: string | undefined;
    if (dec === 'confirm' && f.kind === 'contradiction') { const r = await confirm({ title: 'Contradiction entre documents', message: 'Indiquez votre analyse : quel document fait foi ?', reason: 'required' }); if (!r.ok) return; comment = r.reason; }
    try { const r = await api.post(`/archives/followups/${f.id}/${dec}`, { apply_status: apply, comment }); toast(r.status_applied ? `Statut mis à jour : ${STATUS[r.status_applied]}.` : dec === 'confirm' ? 'Suivi confirmé.' : 'Rapprochement écarté.'); onChange(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  return (
    <ul className="divide-y divide-stone-100">{rows.map((f) => (
      <li key={f.id} className="px-3 py-2.5 text-sm">
        <div className="flex flex-wrap items-center gap-1.5"><Badge tone={f.kind === 'contradiction' ? 'bad' : f.kind === 'realisee_declaree' ? 'good' : 'info'}>{FOLLOW[f.kind]}</Badge><Badge tone={f.status === 'a_valider' ? 'warn' : f.status === 'confirme' ? 'good' : 'neutral'}>{f.status === 'a_valider' ? 'À valider' : f.status === 'confirme' ? 'Confirmé' : 'Écarté'}</Badge><span className="text-xs text-ink-500">correspondance {Math.round(Number(f.score) * 100)} %</span></div>
        <div className="mt-1 grid grid-cols-1 gap-2 md:grid-cols-2">
          <div className="rounded bg-stone-50 px-2 py-1"><div className="text-[11px] text-ink-500">{KIND[f.item_kind]?.label} — <Link className="text-brand-700 hover:underline" to={`/archives/${f.item_document_id}`}>{f.item_document_title}{f.item_meeting_date ? ` (${dfr(f.item_meeting_date)})` : ''}</Link> · statut actuel : {STATUS[f.item_status] ?? '—'}</div>« {f.item_text} »</div>
          <div className="rounded bg-sky-50 px-2 py-1"><div className="text-[11px] text-ink-500">Mention ultérieure — <Link className="text-brand-700 hover:underline" to={`/archives/${f.document_id}`}>{f.followup_document_title}{f.followup_meeting_date ? ` (${dfr(f.followup_meeting_date)})` : ''}</Link>{f.page ? `, p.${f.page}` : ''}</div>« {f.passage} »</div>
        </div>
        {can('archives.edit') && f.status === 'a_valider' && <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
          {['realisee_declaree', 'reportee', 'annulee', 'en_cours_declaree'].includes(f.kind) && <button className="font-medium text-brand-700 hover:underline" onClick={() => decide(f, 'confirm', true)}>Confirmer et mettre le statut à « {STATUS[({ realisee_declaree: 'realisee', reportee: 'reportee', annulee: 'annulee', en_cours_declaree: 'en_cours' } as any)[f.kind]]} »</button>}
          <button className="text-brand-700 hover:underline" onClick={() => decide(f, 'confirm')}>Confirmer le rapprochement {['mentionnee', 'modifiee', 'contradiction'].includes(f.kind) ? '' : 'sans changer le statut'}</button>
          <button className="text-ink-600 hover:underline" onClick={() => decide(f, 'reject')}>Écarter (pas le même sujet)</button>
        </div>}
      </li>))}</ul>
  );
}

export function LinkedDecisions({ type, id }: { type: string; id: number }) {
  const { can } = useApp();
  const r = useLoad(() => (can('archives.read') ? api.get(`/archives/linked?target_type=${type}&target_id=${id}`) : Promise.resolve([])), [type, id]);
  if (!r.data?.length) return null;
  return (
    <div className="mt-3"><div className="mb-1 text-xs font-semibold text-ink-600">Décisions et actions des comptes rendus reliées</div>
      <ul className="space-y-1 text-sm">{r.data.map((x: any) => <li key={x.id}><Badge tone={KIND[x.kind]?.tone}>{KIND[x.kind]?.label}</Badge> {x.text} — <Link className="text-xs text-brand-700 hover:underline" to={`/archives/${x.document_id}`}>{src(x)}</Link></li>)}</ul></div>
  );
}
export function ArchivesCard() {
  const { can } = useApp();
  const d = useLoad(() => (can('archives.read') ? api.get('/archives/dashboard') : Promise.resolve(null)), []);
  if (!d.data) return null; const D = d.data;
  const tile = (l: string, v: ReactNode, tone?: string) => <div className="rounded-md bg-stone-50 px-3 py-2"><div className="text-[11px] text-ink-500">{l}</div><div className={cx('text-lg font-semibold tabular-nums', tone)}>{v}</div></div>;
  return (
    <Card className="xl:col-span-3" title="Décisions et actions des comptes rendus (confirmées)" actions={<Link className="text-xs text-brand-700 hover:underline" to="/archives?onglet=decisions">Détail</Link>}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{tile('Décisions', D.decisions_total)}{tile('Actions en cours', D.actions_en_cours)}{tile('Actions en retard', D.actions_en_retard, D.actions_en_retard ? 'text-red-700' : '')}{tile('À vérifier', D.a_confirmer + D.suivis_a_valider, D.a_confirmer ? 'text-amber-700' : '')}</div>
      {D.en_retard.length > 0 && <ul className="mt-2 space-y-0.5 text-xs">{D.en_retard.slice(0, 4).map((x: any) => <li key={x.id}>⚠ {x.text.slice(0, 120)} — échéance {dfr(x.due_date)}{x.responsible ? `, ${x.responsible}` : ''}</li>)}</ul>}
    </Card>
  );
}
