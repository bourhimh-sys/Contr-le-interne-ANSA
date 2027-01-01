// Importation des feuilles de match : liste des imports, dépôt d'un PDF (texte ou scanné) et écran de validation.
// L'écran de validation montre côte à côte le document original, les informations extraites (avec page, texte source
// et niveau de confiance), les données déjà enregistrées, les contrôles de cohérence et les rapprochements de joueurs.
// Rien n'entre dans les statistiques officielles avant la validation (totale ou par parties).
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { api, ApiError, errorText, qs } from '../lib/api';
import { ScopeNotice } from '../components/ScopeNotice';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Empty, Field, Modal, PageHeader, Select, Spinner, Tabs, inputCls, useConfirm, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { dfr, dtfr } from '../lib/format';
import type { Draft, DField, DPlayer, DEvent, Check, Section } from '../../../server/src/lib/sheet-draft';

const STATUS: Record<string, { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' | 'info' }> = {
  brouillon: { label: 'Brouillon', tone: 'info' }, partiel: { label: 'Validé en partie', tone: 'warn' }, valide: { label: 'Validé', tone: 'good' },
  annule: { label: 'Annulé', tone: 'neutral' }, remplace: { label: 'Remplacé', tone: 'neutral' },
};
const METHOD: Record<string, string> = { texte: 'Texte du PDF', ocr: 'OCR (scan)', mixte: 'Texte + OCR', vide: 'Aucun texte lisible' };
const EV: Record<string, string> = { but: 'But', but_penalty: 'But sur penalty', but_csc: 'But contre son camp', carton_jaune: 'Avertissement', carton_rouge: 'Expulsion', remplacement: 'Remplacement' };
const PROV: Record<string, string> = { texte: 'Texte', ocr: 'OCR', deduit: 'Déduit', calcule: 'Calculé', manuel: 'Saisi' };
const nw = (w: string) => cx(inputCls.replace('w-full', ''), w);   // champ étroit (largeur fixe, non compressible)
const NR = <span className="italic text-ink-400">Non renseigné</span>;
const show = (v: any) => (v == null || v === '' ? NR : String(v));

// ------------------------------------------------------------------ Suppression d'un import (et, sur confirmation, du match validé)
async function deleteImport(r: any, confirm: ReturnType<typeof useConfirm>, toast: ReturnType<typeof useToast>): Promise<boolean> {
  const c = await confirm({ title: 'Supprimer cet import', message: <>Le fichier « {r.filename} » et ses corrections seront supprimés. {r.status === 'valide' || r.status === 'partiel' ? 'Cet import est validé : une seconde confirmation vous sera demandée pour le match enregistré.' : 'Aucune statistique n’est modifiée (import non validé).'}</>, danger: true, reason: true, reasonLabel: 'Motif (facultatif)', confirmLabel: 'Supprimer' });
  if (!c.ok) return false;
  try { await api.del(`/match-imports/${r.id}`, { reason: c.reason }); toast('Import supprimé.'); return true; }
  catch (e) {
    if (e instanceof ApiError && e.details?.code === 'officiel') {
      const m = e.details.match;
      const c2 = await confirm({ title: 'Supprimer aussi le match enregistré ?', message: <>Le match du {dfr(m.date)} contre {m.opponent} a été enregistré à partir de cette feuille ({m.players} joueur(s), {m.events} événement(s)). Il sera supprimé des statistiques officielles (score, minutes, buts, cartons). Les joueurs créés restent dans l’effectif. L’opération est inscrite au journal d’audit.</>, danger: true, confirmLabel: 'Supprimer le match et l’import' });
      if (!c2.ok) return false;
      try { await api.del(`/match-imports/${r.id}`, { reason: c.reason, delete_official: true }); toast('Import et match supprimés.'); return true; } catch (e2) { toast(errorText(e2), 'bad'); return false; }
    }
    toast(errorText(e), 'bad'); return false;
  }
}

// ------------------------------------------------------------------ Liste
export default function MatchImports() {
  const { id } = useParams();
  return id ? <Review id={Number(id)} /> : <ImportList />;
}

function ImportList() {
  const { seasonId, can } = useApp(); const nav = useNavigate(); const confirm = useConfirm(); const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [status, setStatus] = useState('');
  const list = useLoad(() => api.get('/match-imports' + qs({ season_id: seasonId, status })), [seasonId, status]);
  const upload = sp.get('nouveau') === '1';
  return (
    <>
      <PageHeader title="Importation des feuilles de match" subtitle="PDF de la ligue ou feuille scannée : les informations sont extraites, vérifiées et validées avant d’entrer dans les statistiques officielles."
        actions={can('sport.write') && <Button variant="primary" onClick={() => setSp({ nouveau: '1' })}>Importer une feuille (PDF)</Button>} />
      <ScopeNotice kind="sport" />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label="Statut" className="w-56"><Select value={status} onChange={setStatus} placeholder="Tous" options={Object.entries(STATUS).map(([k, v]) => ({ value: k, label: v.label }))} /></Field>
        <Link to="/sport" className="pb-2 text-sm text-brand-700 hover:underline">← Performance sportive</Link>
      </div>
      {list.loading ? <Spinner /> : !list.data?.length ? <Empty>Aucune feuille importée pour cette saison.</Empty> :
        <DataTable rows={list.data} initialSort={{ key: 'created_at', dir: -1 }} onRowClick={(r) => nav(`/sport/feuilles/${r.id}`)} columns={[
          { key: 'created_at', label: 'Importée le', render: (r) => dtfr(r.created_at), className: 'whitespace-nowrap' },
          { key: 'sheet_date', label: 'Date du match', render: (r) => (r.sheet_date ? dfr(r.sheet_date) : NR) },
          { key: 'home_name', label: 'Rencontre', render: (r) => <span>{r.home_name ?? '?'} – {r.away_name ?? '?'}</span> },
          { key: 'method', label: 'Lecture', hideOnMobile: true, render: (r) => <span className="whitespace-nowrap">{METHOD[r.method]}{r.quality != null && ` · ${Math.round(r.quality * 100)} %`}</span> },
          { key: 'status', label: 'Statut', render: (r) => <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge> },
          { key: 'blocking', label: 'Points à traiter', render: (r) => (['annule', 'remplace', 'valide'].includes(r.status) ? '—' : r.blocking ? <Badge tone="bad">{r.blocking} bloquant(s)</Badge> : r.warnings ? <Badge tone="warn">{r.warnings} à vérifier</Badge> : <Badge tone="good">Prêt</Badge>) },
          { key: 'created_by_name', label: 'Par', hideOnMobile: true },
          { key: 'filename', label: 'Fichier', hideOnMobile: true, render: (r) => <span className="block max-w-[14rem] truncate">{r.filename}</span> },
          { key: 'del', label: '', render: (r) => can('sport.write') && <button className="text-xs text-red-700 hover:underline" onClick={async (e) => { e.stopPropagation(); if (await deleteImport(r, confirm, toast)) list.reload(); }}>Supprimer</button> },
        ]} />}
      {upload && <UploadModal targetMatch={sp.get('match')} onClose={() => setSp({})} onDone={(id) => nav(`/sport/feuilles/${id}`)} />}
    </>
  );
}

function UploadModal({ targetMatch, onClose, onDone }: { targetMatch: string | null; onClose: () => void; onDone: (id: number) => void }) {
  const { seasonId } = useApp();
  const matches = useLoad(() => api.get('/matches' + qs({ season_id: seasonId })), [seasonId]);
  const [file, setFile] = useState<File | null>(null); const [target, setTarget] = useState(targetMatch ?? '');
  const [ocr, setOcr] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [dups, setDups] = useState<any[] | null>(null);
  const send = async (allowDuplicate = false) => {
    if (!file) return setErr('Choisissez le fichier PDF de la feuille de match.');
    setBusy(true); setErr(null);
    try {
      const fd = new FormData(); fd.append('file', file); fd.append('season_id', String(seasonId));
      if (target) fd.append('target_match_id', target); if (ocr) fd.append('force_ocr', '1'); if (allowDuplicate) fd.append('allow_duplicate', '1');
      const r = await api.post('/match-imports', fd); onDone(r.id);
    } catch (e) {
      if (e instanceof ApiError && e.details?.code === 'doublon') setDups(e.details.imports); else setErr(errorText(e));
    } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Importer une feuille de match" footer={<><Button onClick={onClose}>Fermer</Button><Button variant="primary" disabled={busy || !file} onClick={() => send(false)}>{busy ? 'Lecture du document…' : 'Lire la feuille'}</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-ink-600">Le document est lu puis présenté pour vérification. <strong>Aucune donnée n’est enregistrée dans les statistiques avant votre validation.</strong> Une feuille scannée est lue par reconnaissance de caractères (OCR) : comptez jusqu’à une ou deux minutes par page.</p>
        <Field label="Fichier PDF *"><input type="file" accept="application/pdf,.pdf" className="block w-full text-sm" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setDups(null); }} /></Field>
        <Field label="Match concerné (facultatif)" help="Si le match est déjà planifié, choisissez-le : l’application vérifiera que la feuille correspond (date, adversaire, domicile).">
          <Select value={target} onChange={setTarget} placeholder="— Nouveau match ou détection automatique —" options={(matches.data ?? []).map((m: any) => ({ value: m.id, label: `${dfr(m.match_date)} · ${m.home ? 'vs' : '@'} ${m.opponent} (${m.competition_name})` }))} />
        </Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ocr} onChange={(e) => setOcr(e.target.checked)} /> Forcer la lecture OCR (si le texte du PDF est inexploitable)</label>
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
        {dups && <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">Ce document a déjà été importé :</p>
          <ul className="my-1 list-disc pl-5">{dups.map((d) => <li key={d.id}><Link className="underline" to={`/sport/feuilles/${d.id}`}>Import n°{d.id}</Link> — {STATUS[d.status]?.label}, le {dtfr(d.created_at)}{d.created_by_name ? ` par ${d.created_by_name}` : ''}</li>)}</ul>
          <p>Un nouvel import ne modifiera rien sans votre validation explicite ; les données déjà validées seront comparées avant tout remplacement.</p>
          <Button size="sm" className="mt-2" disabled={busy} onClick={() => send(true)}>Importer quand même pour comparer</Button>
        </div>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Écran de validation
function Review({ id }: { id: number }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm(); const nav = useNavigate();
  const [v, setV] = useState<any>(null); const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<any>(null);
  const [tab, setTab] = useState('resume'); const [pdf, setPdf] = useState<string | null>(null);
  const [sel, setSel] = useState<Section[]>([]); const [replace, setReplace] = useState<any>(null);
  const load = (r: any) => { setV(r); setDraft(structuredClone(r.draft)); setDirty(false); setSel(r.sections.filter((s: any) => !s.validated).map((s: any) => s.id)); };
  useEffect(() => { api.get(`/match-imports/${id}`).then(load).catch(setErr); }, [id]);
  useEffect(() => {
    let url: string | null = null;
    fetch(`/api/match-imports/${id}/file`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b) { url = URL.createObjectURL(new Blob([b], { type: 'application/pdf' })); setPdf(url); } });
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [id]);
  if (err && !v) return <div className="text-sm text-red-800">{errorText(err)}</div>;
  if (!v || !draft) return <Spinner text="Chargement de l’import…" />;

  const editable = can('sport.write') && ['brouillon', 'partiel'].includes(v.status);
  const checks: Check[] = v.checks ?? [];
  const block = (s: Section) => checks.filter((c) => c.section === s && c.severity === 'bloquant').length;
  const upd = (fn: (d: Draft) => void) => { const d = structuredClone(draft); fn(d); setDraft(d); setDirty(true); };
  const save = async (extra: any = {}) => { setBusy('save'); setErr(null); try { const r = await api.put(`/match-imports/${id}/draft`, { draft, ...extra }); load(r); return r; } catch (e) { setErr(e); throw e; } finally { setBusy(null); } };
  const validate = async (sections: Section[], confirm_replace = false) => {
    try {
      if (dirty) await save();
      setBusy('validate'); setErr(null);
      const r = await api.post(`/match-imports/${id}/validate`, { sections, confirm_replace });
      load(r); setReplace(null); invalidateRefs('/players', '/competitions');
      toast(`Validé : ${sections.length} partie(s) enregistrée(s) dans les statistiques officielles${r.players_created ? ` ; ${r.players_created} joueur(s) créé(s)` : ''}.`);
    } catch (e) {
      if (e instanceof ApiError && e.details?.code === 'remplacement') setReplace({ ...e.details, sections });
      else setErr(e);
    } finally { setBusy(null); }
  };
  const reextract = async () => {
    const force = await confirm({ title: 'Relancer l’extraction', message: 'Le document sera relu entièrement par reconnaissance de caractères (OCR). Les corrections non validées de ce brouillon seront perdues (elles restent tracées dans le journal).', confirmLabel: 'Relancer' });
    if (!force.ok) return;
    setBusy('reextract'); try { load(await api.post(`/match-imports/${id}/reextract`, { force_ocr: true })); toast('Extraction relancée.'); } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  const cancel = async () => {
    const r = await confirm({ title: 'Annuler l’import', message: 'Le brouillon sera clôturé sans rien enregistrer dans les statistiques. Le document original reste archivé.', danger: true, reason: true, confirmLabel: 'Annuler l’import' });
    if (!r.ok) return;
    try { await api.post(`/match-imports/${id}/cancel`, { reason: r.reason ?? '' }); nav('/sport/feuilles'); } catch (e) { setErr(e); }
  };
  const st = STATUS[v.status];
  const errChecks: Check[] | null = err instanceof ApiError && err.details?.code === 'bloquant' ? err.details.checks : null;

  return (
    <>
      <PageHeader title="Vérification de la feuille de match"
        subtitle={<span className="flex flex-wrap items-center gap-2"><Badge tone={st.tone}>{st.label}</Badge><span>{v.filename}</span><span>· {METHOD[v.method]}{v.quality != null ? ` (confiance moyenne ${Math.round(v.quality * 100)} %)` : ''}</span><span>· importée le {dtfr(v.created_at)} par {v.created_by_name ?? '—'}</span>{v.validated_at && <span>· validée le {dtfr(v.validated_at)} par {v.validated_by_name}</span>}</span>}
        actions={<><Link to="/sport/feuilles" className="text-sm text-brand-700 hover:underline">← Tous les imports</Link>{can('sport.write') && <Button size="sm" variant="ghost" className="text-red-700" onClick={async () => { if (await deleteImport(v, confirm, toast)) nav('/sport/feuilles'); }}>Supprimer cet import</Button>}</>} />

      {editable && <div className="sticky top-0 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-white/95 px-3 py-2 shadow-sm backdrop-blur">
        <Button onClick={() => save().then(() => toast('Brouillon enregistré (aucune statistique modifiée).')).catch(() => {})} disabled={!!busy}>{busy === 'save' ? 'Enregistrement…' : dirty ? 'Enregistrer le brouillon •' : 'Enregistrer le brouillon'}</Button>
        <span className="mx-1 hidden h-6 w-px bg-stone-200 sm:block" />
        {v.sections.map((s: any) => (
          <label key={s.id} className={cx('flex items-center gap-1.5 rounded px-2 py-1 text-xs', s.validated ? 'bg-emerald-50 text-emerald-800' : 'bg-stone-50')}>
            {s.validated ? '✓' : <input type="checkbox" checked={sel.includes(s.id)} onChange={(e) => setSel(e.target.checked ? [...sel, s.id] : sel.filter((x) => x !== s.id))} />}
            {s.label}{!s.validated && block(s.id) > 0 && <Badge tone="bad">{block(s.id)}</Badge>}
          </label>
        ))}
        <Button variant="primary" disabled={!!busy || !sel.length} onClick={() => validate(sel)}>{busy === 'validate' ? 'Validation…' : 'Valider la sélection'}</Button>
        <Button disabled={!!busy} onClick={() => validate(v.sections.filter((s: any) => !s.validated).map((s: any) => s.id))}>Tout valider</Button>
        <span className="flex-1" />
        <Button size="sm" disabled={!!busy} onClick={reextract}>{busy === 'reextract' ? 'Lecture…' : 'Relancer l’extraction'}</Button>
        {!v.validated_sections.length && <Button size="sm" variant="ghost" onClick={cancel}>Annuler l’import</Button>}
      </div>}
      {err && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{errChecks ? <><p className="font-medium">{err.message}</p><ul className="mt-1 list-disc pl-5">{errChecks.map((c) => <li key={c.id}>{c.message}</li>)}</ul></> : errorText(err)}</div>}
      {v.status === 'remplace' && <div className="mb-3 rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-sm">Cet import a été remplacé par un import plus récent ; il est conservé pour l’historique.</div>}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="xl:sticky xl:top-16 xl:self-start">
          <Card title="Document original" pad={false} actions={pdf && <a href={pdf} target="_blank" rel="noreferrer" className="text-xs text-brand-700 hover:underline">Ouvrir dans un onglet</a>}>
            {pdf ? <iframe title="Feuille de match (PDF original)" src={pdf} className="h-[48vh] w-full rounded-b-lg xl:h-[78vh]" /> : <Spinner text="Chargement du PDF…" />}
            <DocInfo v={v} />
          </Card>
        </div>
        <div className="min-w-0">
          <Tabs value={tab} onChange={setTab} tabs={[
            { value: 'resume', label: 'Ce qui a été lu' },
            { value: 'controles', label: `Contrôles (${checks.filter((c) => c.severity === 'bloquant').length} bloquant${checks.filter((c) => c.severity === 'bloquant').length > 1 ? 's' : ''})` },
            { value: 'match', label: 'Match' }, { value: 'compo', label: 'Composition' }, { value: 'events', label: `Événements (${draft.events.filter((e) => e.include).length})` }, { value: 'histo', label: 'Historique' }]} />
          {tab === 'resume' && <Summary v={v} draft={draft} checks={checks} goto={setTab} />}
          {tab === 'controles' && <Checks checks={checks} draft={draft} editable={editable} upd={upd} goto={(s) => setTab(s === 'match' ? 'match' : s === 'composition' ? 'compo' : 'events')} />}
          {tab === 'match' && <MatchTab v={v} draft={draft} editable={editable && !v.validated_sections.includes('match')} upd={upd} />}
          {tab === 'compo' && <CompoTab v={v} draft={draft} editable={editable && !v.validated_sections.includes('composition')} upd={upd} />}
          {tab === 'events' && <EventsTab v={v} draft={draft} editable={editable && !v.validated_sections.includes('evenements')} upd={upd} />}
          {tab === 'histo' && <History v={v} />}
        </div>
      </div>
      {replace && <ReplaceModal info={replace} draft={draft} onClose={() => setReplace(null)} onConfirm={() => validate(replace.sections, true)} busy={busy === 'validate'} />}
    </>
  );
}

function DocInfo({ v }: { v: any }) {
  const d = v.extraction?.doc;
  if (!d) return null;
  return (
    <div className="space-y-1 border-t border-stone-100 px-3 py-2 text-xs text-ink-600">
      <div>{d.numPages} page(s) · {d.pages.map((p: any) => `p.${p.page} : ${METHOD[p.method] ?? p.method}${p.rotation ? `, redressée de ${p.rotation}°` : ''}${p.method === 'ocr' ? `, confiance ${Math.round(p.confidence * 100)} %` : ''}`).join(' ; ')}</div>
      {!v.ocr_available && <div className="text-amber-800">La reconnaissance de caractères (OCR) n’est pas disponible sur cette installation : seuls les PDF contenant du texte peuvent être lus.</div>}
      {[...(d.warnings ?? []), ...(v.draft.warnings ?? []).filter((w: string) => !(d.warnings ?? []).includes(w))].map((w: string) => <div key={w} className="text-amber-800">⚠ {w}</div>)}
    </div>
  );
}

// ------------------------------------------------------------------ Résumé lisible de la lecture
function Summary({ v, draft, checks, goto }: { v: any; draft: Draft; checks: Check[]; goto: (t: string) => void }) {
  const m = draft.match; const club = draft.club_side.value;
  const name = (s: 'home' | 'away') => draft.aliases?.[s] ? `${draft.aliases[s]} — ${s === 'home' ? m.home_name.value : m.away_name.value}` : (s === 'home' ? m.home_name.value : m.away_name.value) ?? '?';
  const team = (s: 'home' | 'away') => draft.players.filter((p) => p.side === s);
  const evs = [...draft.events].filter((e) => e.include).sort((a, b) => (a.minute.value ?? 999) - (b.minute.value ?? 999));
  const pname = (s: string | null, n: number | null) => (n == null ? null : draft.players.find((p) => p.side === s && p.number.value === n)?.name.value);
  const block = checks.filter((c) => c.severity === 'bloquant');
  const Col = ({ s }: { s: 'home' | 'away' }) => (
    <div className="min-w-0">
      <div className={cx('mb-1 text-sm font-semibold', s === club && 'text-brand-800')}>{name(s)}{s === club && <Badge tone="good">Votre club</Badge>}</div>
      <div className="text-[11px] uppercase text-ink-500">Titulaires</div>
      <ul className="mb-1 text-sm">{team(s).filter((p) => p.starter.value).map((p) => <li key={p.key}><span className="inline-block w-6 tabular-nums text-ink-500">{p.number.value ?? '?'}</span>{p.name.value ?? NR}{p.captain ? ' (C)' : ''}</li>)}</ul>
      <div className="text-[11px] uppercase text-ink-500">Remplaçants</div>
      <ul className="text-sm text-ink-600">{team(s).filter((p) => !p.starter.value).map((p) => <li key={p.key}><span className="inline-block w-6 tabular-nums text-ink-500">{p.number.value ?? '?'}</span>{p.name.value ?? NR}</li>)}</ul>
    </div>
  );
  return (
    <div className="space-y-3">
      <Card>
        <div className="text-xs text-ink-500">{m.competition.value ?? 'Compétition non lue'}{m.round.value ? ` · ${m.round.value}` : ''} · {m.date.value ? dfr(m.date.value) : 'date non lue'}{m.time.value ? ` à ${m.time.value}` : ''}{m.venue.value ? ` · ${m.venue.value}` : ''}</div>
        <div className="mt-1 text-lg font-semibold">{name('home')} <span className="mx-2 tabular-nums">{m.score_home.value ?? '?'} – {m.score_away.value ?? '?'}</span> {name('away')}</div>
        {m.referee.value && <div className="text-xs text-ink-500">Arbitre : {m.referee.value}</div>}
        {!club && <div className="mt-2 text-sm text-red-800">Votre club n’a pas été reconnu parmi les deux équipes : indiquez-le dans l’onglet « Match ».</div>}
      </Card>
      <Card title="Compositions lues"><div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><Col s="home" /><Col s="away" /></div></Card>
      <Card title={`Événements lus (${evs.length})`}>
        {!evs.length ? <p className="text-sm text-ink-500">Aucun événement lu.</p> : <ul className="space-y-0.5 text-sm">{evs.map((e) => (
          <li key={e.id}><span className="inline-block w-10 tabular-nums">{e.minute.value != null ? `${e.minute.value}′` : '?'}</span><span className="inline-block w-14 text-ink-500">{e.side.value ? (draft.aliases?.[e.side.value] ?? (e.side.value === 'home' ? 'Rec.' : 'Vis.')) : '?'}</span>
            {EV[e.type.value ?? ''] ?? '?'} — {e.type.value === 'remplacement' ? `sort ${e.number.value ?? '?'} ${e.name.value ?? pname(e.side.value, e.number.value) ?? ''}, entre ${e.numberIn.value ?? '?'} ${e.nameIn.value ?? pname(e.side.value, e.numberIn.value) ?? ''}` : `${e.number.value ?? ''} ${e.name.value ?? pname(e.side.value, e.number.value) ?? ''}`}</li>))}</ul>}
      </Card>
      <div className={cx('rounded-md border px-3 py-2 text-sm', block.length ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900')}>
        {block.length ? <>Avant de valider : {block.length} point(s) à régler. <button className="underline" onClick={() => goto('controles')}>Voir les contrôles</button></> : 'Tout est prêt : vérifiez, puis « Tout valider ».'}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Contrôles
function Checks({ checks, draft, editable, upd, goto }: { checks: Check[]; draft: Draft; editable: boolean; upd: (fn: (d: Draft) => void) => void; goto: (s: Section) => void }) {
  if (!checks.length) return <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-900">Aucune anomalie détectée. Vérifiez tout de même les informations avant de valider.</div>;
  const groups: [Section, string][] = [['match', 'Informations du match'], ['composition', 'Composition et rapprochement des joueurs'], ['evenements', 'Événements et score']];
  return (
    <div className="space-y-3">
      <p className="text-xs text-ink-500">Les points <strong className="text-red-800">bloquants</strong> empêchent la validation de la partie concernée. Une contradiction peut être corrigée, ou acceptée telle quelle avec un commentaire ; elle n’est jamais tranchée automatiquement. Enregistrez le brouillon pour mettre à jour les contrôles.</p>
      {groups.map(([s, title]) => {
        const list = checks.filter((c) => c.section === s); if (!list.length) return null;
        return (
          <Card key={s} title={<button className="hover:underline" onClick={() => goto(s)}>{title}</button>} pad={false}>
            <ul className="divide-y divide-stone-100">{list.map((c) => {
              const res = draft.resolutions[c.id];
              return (
                <li key={c.id} className="flex flex-col gap-1.5 px-3 py-2 text-sm">
                  <div className="flex items-start gap-2"><Badge tone={c.severity === 'bloquant' ? 'bad' : 'warn'}>{c.severity === 'bloquant' ? 'Bloquant' : 'À vérifier'}</Badge><span>{c.message}</span></div>
                  {c.id === 'joueurs_absents' && editable && <div className="pl-1"><Button size="sm" variant="primary" onClick={() => upd((d) => { for (const k of (c.ref ?? '').split(',')) { const p = d.players.find((x) => x.key === k); if (p && p.decision?.kind === 'unresolved') p.decision = { kind: 'create', player_id: null, confirmed: true, create_name: p.name.value, create_license: p.license.value }; } })}>Créer ces joueurs dans l’effectif (avec leur licence)</Button> <span className="text-xs text-ink-500">puis « Enregistrer le brouillon »</span></div>}
                  {c.acceptable && editable && (
                    <div className="flex flex-wrap items-center gap-2 pl-1 text-xs">
                      <label className="flex items-center gap-1"><input type="checkbox" checked={!!res?.accepted} onChange={(e) => upd((d) => { d.resolutions[c.id] = { accepted: e.target.checked, comment: d.resolutions[c.id]?.comment ?? '' }; })} /> Accepter tel quel</label>
                      <input className={cx(inputCls, 'max-w-md py-1 text-xs')} placeholder="Commentaire obligatoire (justification)" value={res?.comment ?? ''} onChange={(e) => upd((d) => { d.resolutions[c.id] = { accepted: d.resolutions[c.id]?.accepted ?? false, comment: e.target.value }; })} />
                      {res?.by && <span className="text-ink-500">par {res.by}{res.at ? ` le ${dtfr(res.at)}` : ''}</span>}
                    </div>
                  )}
                </li>
              );
            })}</ul>
          </Card>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ Champs avec provenance
function Prov({ f, compact }: { f: DField<any> | undefined; compact?: boolean }) {
  if (!f) return null;
  const p = f.prov;
  if (f.extracted == null && !p) return <span className="text-[11px] text-ink-400">Absent du document</span>;
  const conf = p ? Math.round(p.confidence * 100) : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-[11px] text-ink-500" title={p?.source ?? ''}>
      {f.edited && <Badge tone="info">Corrigé</Badge>}
      {p && <span className={cx('rounded px-1', conf != null && conf < 60 ? 'bg-amber-100 text-amber-900' : 'bg-stone-100')}>{PROV[p.method] ?? p.method}{p.page ? ` p.${p.page}` : ''}{conf != null && p.method !== 'manuel' ? ` · ${conf} %` : ''}</span>}
      {f.edited && <span>lu : {f.extracted == null ? '—' : String(f.extracted)}</span>}
      {p?.source && !compact && <span className="max-w-[16rem] truncate italic">« {p.source} »</span>}
    </span>
  );
}

function Row({ label, f, official, children }: { label: string; f?: DField<any>; official?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-stone-100 py-2 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,11rem)] sm:items-start sm:gap-3">
      <div className="text-xs font-medium text-ink-600 sm:pt-1.5">{label}</div>
      <div className="min-w-0 space-y-0.5">{children}<Prov f={f} /></div>
      <div className="text-xs text-ink-500 sm:pt-1.5">{official !== undefined && <><span className="text-[10px] uppercase tracking-wide text-ink-400">Enregistré : </span>{official}</>}</div>
    </div>
  );
}
const txt = (f: DField<any>, editable: boolean, onChange: (x: string | null) => void, type = 'text') =>
  <input type={type} className={inputCls} disabled={!editable} value={f.value ?? ''} placeholder="Non renseigné" onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)} />;
const intv = (s: string | null) => (s == null || s.trim() === '' || !/^\d+$/.test(s.trim()) ? null : Number(s.trim()));

function MatchTab({ v, draft, editable, upd }: { v: any; draft: Draft; editable: boolean; upd: (fn: (d: Draft) => void) => void }) {
  const m = draft.match; const o = v.official?.match; const club = draft.club_side.value;
  const comps = v.competitions as any[];
  const set = (k: keyof Draft['match'], val: any) => upd((d) => { (d.match as any)[k].value = val; });
  return (
    <Card>
      {!editable && v.validated_sections.includes('match') && <p className="mb-2 text-xs text-emerald-800">Partie validée : les informations du match sont enregistrées dans les statistiques officielles.</p>}
      <Row label="Côté du club" f={draft.club_side} official={o ? (o.home ? 'Domicile' : 'Extérieur') : undefined}>
        <Select value={club ?? ''} disabled={!editable} onChange={(x) => upd((d) => { d.club_side.value = (x || null) as any; })} placeholder="Club non reconnu — à indiquer" options={[{ value: 'home', label: `Équipe recevante (${m.home_name.value ?? '?'})` }, { value: 'away', label: `Équipe visiteuse (${m.away_name.value ?? '?'})` }]} />
      </Row>
      <Row label="Équipe du club" official={o?.team_name}>
        <Select value={draft.team_id ?? ''} disabled={!editable} onChange={(x) => upd((d) => { d.team_id = x ? Number(x) : null; })} options={(v.teams as any[]).map((t) => ({ value: t.id, label: t.name }))} placeholder="Choisir" />
      </Row>
      <Row label="Compétition" f={m.competition} official={o?.competition_name}>
        <Select value={draft.competition_id ?? ''} disabled={!editable} onChange={(x) => upd((d) => { d.competition_id = x ? Number(x) : null; if (x) d.competition_name = comps.find((c) => c.id === Number(x))?.name ?? d.competition_name; })}
          placeholder="— Nouvelle compétition (nom ci-dessous) —" options={comps.filter((c) => !draft.team_id || c.team_id === draft.team_id).map((c) => ({ value: c.id, label: c.name }))} />
        {!draft.competition_id && <input className={cx(inputCls, 'mt-1')} disabled={!editable} value={draft.competition_name ?? ''} placeholder="Nom de la compétition à créer" onChange={(e) => upd((d) => { d.competition_name = e.target.value || null; })} />}
      </Row>
      <Row label="Date du match" f={m.date} official={o ? dfr(o.match_date) : undefined}>{txt(m.date, editable, (x) => set('date', x), 'date')}</Row>
      <Row label="Heure" f={m.time}>{txt(m.time, editable, (x) => set('time', x))}</Row>
      <Row label="Journée / tour" f={m.round} official={o ? show(o.round) : undefined}>{txt(m.round, editable, (x) => set('round', x))}</Row>
      <Row label="Équipe recevante" f={m.home_name}>{txt(m.home_name, editable, (x) => set('home_name', x))}</Row>
      <Row label="Équipe visiteuse" f={m.away_name} official={o ? o.opponent + ' (adversaire)' : undefined}>{txt(m.away_name, editable, (x) => set('away_name', x))}</Row>
      <Row label="Score final" f={m.score_home.prov ? m.score_home : m.score_away} official={o ? (o.goals_for == null ? 'Non joué' : o.home ? `${o.goals_for} – ${o.goals_against}` : `${o.goals_against} – ${o.goals_for}`) : undefined}>
        <div className="flex items-center gap-2"><input className={nw('w-20 min-w-[4rem]')} disabled={!editable} inputMode="numeric" value={m.score_home.value ?? ''} onChange={(e) => set('score_home', intv(e.target.value))} /><span>–</span><input className={nw('w-20 min-w-[4rem]')} disabled={!editable} inputMode="numeric" value={m.score_away.value ?? ''} onChange={(e) => set('score_away', intv(e.target.value))} /><span className="text-xs text-ink-500">(recevant – visiteur)</span></div>
      </Row>
      <Row label="Mi-temps" f={m.half_home}>
        <div className="flex items-center gap-2"><input className={nw('w-20 min-w-[4rem]')} disabled={!editable} inputMode="numeric" value={m.half_home.value ?? ''} onChange={(e) => set('half_home', intv(e.target.value))} /><span>–</span><input className={nw('w-20 min-w-[4rem]')} disabled={!editable} inputMode="numeric" value={m.half_away.value ?? ''} onChange={(e) => set('half_away', intv(e.target.value))} /></div>
      </Row>
      <Row label="Stade" f={m.venue} official={o ? show(o.venue) : undefined}>{txt(m.venue, editable, (x) => set('venue', x))}</Row>
      <Row label="Arbitre central" f={m.referee} official={o ? show(o.referee) : undefined}>{txt(m.referee, editable, (x) => set('referee', x))}</Row>
      <Row label="Durée du match (min)"><input className={nw('w-24 min-w-[5rem]')} disabled={!editable} inputMode="numeric" value={draft.duration} onChange={(e) => upd((d) => { d.duration = intv(e.target.value) ?? d.duration; })} /></Row>
      {draft.officials.map((x, i) => <Row key={x.role} label={x.role} f={x.name}>{txt(x.name, editable, (val) => upd((d) => { d.officials[i].name.value = val; }))}</Row>)}
    </Card>
  );
}

// ------------------------------------------------------------------ Composition et rapprochements
const MATCH_TONE: Record<string, 'good' | 'info' | 'warn' | 'bad'> = { confirme: 'good', propose: 'info', ambigu: 'warn', aucun: 'bad' };
const MATCH_LABEL: Record<string, string> = { licence: 'Licence identique', alias: 'Nom déjà rapproché', nom_exact: 'Nom identique', nom: 'Nom proche', aucun: 'Aucune correspondance' };

function CompoTab({ v, draft, editable, upd }: { v: any; draft: Draft; editable: boolean; upd: (fn: (d: Draft) => void) => void }) {
  const club = draft.club_side.value;
  const confirm = useConfirm();
  const [showOpp, setShowOpp] = useState(false);
  const roster = v.roster as any[];
  if (!club) return <Empty>Indiquez d’abord de quel côté joue le club (onglet « Match »).</Empty>;
  const mine = draft.players.filter((p) => p.side === club);
  const opp = draft.players.filter((p) => p.side !== club);
  const idx = (p: DPlayer) => draft.players.indexOf(p);
  const P = (p: DPlayer, fn: (x: DPlayer) => void) => upd((d) => fn(d.players[idx(p)]));
  const pending = mine.filter((p) => p.decision?.kind === 'existing' && !p.decision.confirmed);
  const official = v.official?.appearances as any[] | undefined;
  return (
    <div className="space-y-3">
      {!editable && v.validated_sections.includes('composition') && <p className="text-xs text-emerald-800">Partie validée : composition et minutes enregistrées.</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-600">
        <span>{mine.length} joueur(s) lu(s) · {mine.filter((p) => p.starter.value).length} titulaire(s)</span>
        {editable && pending.length > 0 && <Button size="sm" onClick={() => upd((d) => { for (const p of d.players) if (p.side === club && p.decision?.kind === 'existing' && !p.decision.confirmed) p.decision.confirmed = true; })}>Confirmer les {pending.length} proposition(s) affichée(s)</Button>}
        {editable && (() => {
          const absent = mine.filter((p) => p.match?.status === 'aucun' && p.decision?.kind === 'unresolved' && p.name.value);
          return absent.length > 0 && <Button size="sm" onClick={async () => {
            const r = await confirm({ title: `Créer ${absent.length} joueur(s)`, message: <div><p className="mb-2">Ces joueurs de la feuille n’existent pas dans l’effectif ; ils seront créés à la validation, avec le nom et la licence lus :</p><ul className="max-h-48 list-disc overflow-y-auto pl-5 text-xs">{absent.map((p) => <li key={p.key}>{p.number.value ?? '?'} · {p.name.value}{p.license.value ? ` (lic. ${p.license.value})` : ''}</li>)}</ul><p className="mt-2 text-xs text-ink-500">Les joueurs « plusieurs possibles » ne sont pas concernés : choisissez-les un par un.</p></div>, confirmLabel: 'Créer ces joueurs' });
            if (r.ok) upd((d) => { for (const p of d.players) if (absent.some((a) => a.key === p.key)) p.decision = { kind: 'create', player_id: null, confirmed: true, create_name: p.name.value, create_license: p.license.value }; });
          }}>Créer les {absent.length} joueur(s) absents de l’effectif</Button>;
        })()}
        {editable && <Button size="sm" onClick={() => upd((d) => { const n = d.players.filter((p) => p.key.startsWith('m')).length + 1; d.players.push({ key: `m${n}`, side: club, number: { value: null, extracted: null, prov: null }, name: { value: null, extracted: null, prov: null }, license: { value: null, extracted: null, prov: null }, starter: { value: false, extracted: null, prov: null }, captain: false, minute_in: { value: null, extracted: null, prov: null }, minute_out: { value: null, extracted: null, prov: null }, match: null, decision: { kind: 'unresolved', player_id: null, confirmed: false }, remember: false }); })}>Ajouter un joueur oublié</Button>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-2 py-2 text-left">N°</th><th className="px-2 text-left">Nom sur la feuille</th><th className="px-2">Tit.</th><th className="px-2 text-left">Joueur de l’effectif</th><th className="px-2 text-right">Min.</th>{official && <th className="px-2 text-left">Enregistré</th>}</tr></thead>
          <tbody className="divide-y divide-stone-100">{mine.map((p) => {
            const dec = p.decision ?? { kind: 'unresolved', player_id: null, confirmed: false };
            const sel = dec.kind === 'existing' ? String(dec.player_id ?? '') : dec.kind === 'create' ? 'create' : dec.kind === 'ignore' ? 'ignore' : '';
            const cands = p.match?.candidates ?? [];
            const off = official?.find((a) => (dec.kind === 'existing' && a.player_id === dec.player_id) || (p.number.value != null && a.shirt_number === p.number.value));
            const mn = v.minutes?.[p.key];
            return (
              <tr key={p.key} className={cx('align-top', dec.kind === 'ignore' && 'opacity-50')}>
                <td className="px-2 py-1.5"><input className={nw('w-14 min-w-[3.5rem] px-1.5')} disabled={!editable} inputMode="numeric" value={p.number.value ?? ''} onChange={(e) => P(p, (x) => { x.number.value = intv(e.target.value); })} /><Prov compact f={p.number.edited || (p.number.prov?.confidence ?? 1) < 0.6 ? p.number : undefined} /></td>
                <td className="min-w-[12rem] px-2 py-1.5"><input className={inputCls} disabled={!editable} value={p.name.value ?? ''} placeholder="Nom illisible" onChange={(e) => P(p, (x) => { x.name.value = e.target.value || null; })} />
                  <div className="mt-0.5 flex flex-wrap gap-1 text-[11px] text-ink-500">{p.license.value && <span>Lic. {p.license.value}</span>}{p.captain && <Badge tone="neutral">Capitaine</Badge>}<Prov f={p.name} /></div></td>
                <td className="px-2 py-1.5 text-center"><input type="checkbox" disabled={!editable} checked={!!p.starter.value} onChange={(e) => P(p, (x) => { x.starter.value = e.target.checked; })} aria-label="Titulaire" />{p.starter.prov?.method === 'deduit' && p.starter.prov.confidence < 0.6 && <div className="text-[10px] text-amber-700">déduit</div>}</td>
                <td className="min-w-[16rem] px-2 py-1.5">
                  <div className="mb-1 flex flex-wrap items-center gap-1">{p.match && <Badge tone={MATCH_TONE[p.match.status]}>{p.match.status === 'ambigu' ? 'Plusieurs possibles' : MATCH_LABEL[p.match.method]}{p.match.status !== 'aucun' && p.match.method === 'nom' ? ` ${Math.round(p.match.score * 100)} %` : ''}</Badge>}
                    {dec.kind === 'existing' && (dec.confirmed ? <Badge tone="good">Confirmé</Badge> : <Badge tone="warn">À confirmer</Badge>)}</div>
                  <select className={inputCls} disabled={!editable} value={sel} onChange={(e) => P(p, (x) => {
                    const val = e.target.value;
                    x.decision = val === 'create' ? { kind: 'create', player_id: null, confirmed: true, create_name: x.name.value, create_license: x.license.value } : val === 'ignore' ? { kind: 'ignore', player_id: null, confirmed: true } : val ? { kind: 'existing', player_id: Number(val), confirmed: true } : { kind: 'unresolved', player_id: null, confirmed: false };
                  })}>
                    <option value="">— À rapprocher —</option>
                    {cands.length > 0 && <optgroup label="Correspondances possibles">{cands.map((c) => <option key={c.id} value={c.id}>{c.full_name} ({Math.round(c.score * 100)} %{c.usual_number != null ? `, n° habituel ${c.usual_number}` : ''})</option>)}</optgroup>}
                    <optgroup label="Tout l’effectif">{roster.filter((r) => !cands.some((c) => c.id === r.id)).map((r) => <option key={r.id} value={r.id}>{r.full_name}{r.active ? '' : ' (inactif)'}</option>)}</optgroup>
                    <option value="create">+ Créer un nouveau joueur</option>
                    <option value="ignore">Ignorer cette ligne (ne pas enregistrer)</option>
                  </select>
                  {dec.kind === 'existing' && !dec.confirmed && editable && <button className="mt-1 text-xs text-brand-700 hover:underline" onClick={() => P(p, (x) => { x.decision!.confirmed = true; })}>Confirmer ce rapprochement</button>}
                  {dec.kind === 'create' && <div className="mt-1 grid grid-cols-2 gap-1">
                    <input className={cx(inputCls, 'text-xs')} disabled={!editable} placeholder="Nom complet" value={dec.create_name ?? ''} onChange={(e) => P(p, (x) => { x.decision!.create_name = e.target.value; })} />
                    <input className={cx(inputCls, 'text-xs')} disabled={!editable} placeholder="N° de licence" value={dec.create_license ?? ''} onChange={(e) => P(p, (x) => { x.decision!.create_license = e.target.value || null; })} />
                    <label className="col-span-2 flex items-center gap-1 text-xs"><input type="checkbox" disabled={!editable} checked={!!dec.from_academy} onChange={(e) => P(p, (x) => { x.decision!.from_academy = e.target.checked; })} /> Formé au club</label></div>}
                  {dec.kind === 'existing' && <label className="mt-1 flex items-center gap-1 text-[11px] text-ink-500"><input type="checkbox" disabled={!editable} checked={p.remember} onChange={(e) => P(p, (x) => { x.remember = e.target.checked; })} /> Mémoriser cette écriture du nom</label>}
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-xs">{mn ? (mn.minutes == null ? <span className="text-amber-700">à compléter</span> : <>{mn.minutes}′{mn.entered && mn.minute_in ? <div className="text-ink-400">{mn.minute_in}′→{mn.minute_out}′</div> : null}</>) : '—'}</td>
                {official && <td className="px-2 py-1.5 text-xs text-ink-500">{off ? `${off.full_name}${off.shirt_number != null ? ` n°${off.shirt_number}` : ''}, ${off.minutes}′` : '—'}</td>}
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <p className="text-xs text-ink-500">Les minutes sont calculées à partir des titulaires, des remplacements et des expulsions retenus (enregistrez le brouillon pour les recalculer). Aucun joueur n’est créé ni fusionné sans votre choix explicite.</p>
      <button className="text-sm text-brand-700 hover:underline" onClick={() => setShowOpp(!showOpp)}>{showOpp ? 'Masquer' : 'Afficher'} l’équipe adverse ({opp.length} joueurs lus)</button>
      {showOpp && <div className="rounded-lg border border-stone-200 bg-white p-3 text-sm"><ul className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">{opp.map((p) => <li key={p.key}>{p.number.value ?? '?'} · {p.name.value ?? NR}{p.starter.value ? '' : ' (remplaçant)'}</li>)}</ul></div>}
    </div>
  );
}

// ------------------------------------------------------------------ Événements
function EventsTab({ v, draft, editable, upd }: { v: any; draft: Draft; editable: boolean; upd: (fn: (d: Draft) => void) => void }) {
  const club = draft.club_side.value; const m = draft.match;
  const sideName = (s: string | null) => (s === 'home' ? draft.aliases?.home ?? m.home_name.value ?? 'Recevant' : s === 'away' ? draft.aliases?.away ?? m.away_name.value ?? 'Visiteur' : '?');
  const E = (e: DEvent, fn: (x: DEvent) => void) => upd((d) => fn(d.events.find((x) => x.id === e.id)!));
  const evs = [...draft.events].sort((a, b) => (a.minute.value ?? 999) - (b.minute.value ?? 999));
  const f0 = (value: any): DField<any> => ({ value, extracted: null, prov: null });
  const off = v.official?.events as any[] | undefined;
  return (
    <div className="space-y-3">
      {!editable && v.validated_sections.includes('evenements') && <p className="text-xs text-emerald-800">Partie validée : événements enregistrés.</p>}
      <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-2 py-2">Retenu</th><th className="px-2 text-left">Min.</th><th className="px-2 text-left">Équipe</th><th className="px-2 text-left">Type</th><th className="px-2 text-left">N°</th><th className="px-2 text-left">Joueur</th><th className="px-2 text-left">N° entrant</th><th className="px-2 text-left">Source</th></tr></thead>
          <tbody className="divide-y divide-stone-100">{evs.map((e) => (
            <tr key={e.id} className={cx('align-top', !e.include && 'opacity-50', e.side.value === club && 'bg-brand-50/30')}>
              <td className="px-2 py-1.5 text-center"><input type="checkbox" disabled={!editable} checked={e.include} onChange={(x) => E(e, (y) => { y.include = x.target.checked; })} aria-label="Retenir l’événement" /></td>
              <td className="px-2 py-1.5"><input className={nw('w-16 min-w-[4rem] px-1.5')} disabled={!editable} inputMode="numeric" value={e.minute.value ?? ''} onChange={(x) => E(e, (y) => { y.minute.value = intv(x.target.value); })} /></td>
              <td className="px-2 py-1.5"><select className={nw('w-36 min-w-[8rem]')} disabled={!editable} value={e.side.value ?? ''} onChange={(x) => E(e, (y) => { y.side.value = (x.target.value || null) as any; })}><option value="">?</option><option value="home">{sideName('home')}</option><option value="away">{sideName('away')}</option></select></td>
              <td className="px-2 py-1.5"><select className={nw('w-40 min-w-[9rem]')} disabled={!editable} value={e.type.value ?? ''} onChange={(x) => E(e, (y) => { y.type.value = (x.target.value || null) as any; })}><option value="">?</option>{Object.entries(EV).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
              <td className="px-2 py-1.5"><input className={nw('w-14 min-w-[3.5rem] px-1.5')} disabled={!editable} inputMode="numeric" value={e.number.value ?? ''} onChange={(x) => E(e, (y) => { y.number.value = intv(x.target.value); })} title={e.type.value === 'remplacement' ? 'Joueur sortant' : ''} /></td>
              <td className="min-w-[9rem] px-2 py-1.5"><input className={inputCls} disabled={!editable} value={e.name.value ?? ''} placeholder={e.type.value === 'remplacement' ? 'Sortant' : 'Nom'} onChange={(x) => E(e, (y) => { y.name.value = x.target.value || null; })} />{e.type.value === 'remplacement' && e.nameIn.value && <div className="text-[11px] text-ink-500">Entrant : {e.nameIn.value}</div>}</td>
              <td className="px-2 py-1.5">{e.type.value === 'remplacement' ? <input className={nw('w-14 min-w-[3.5rem] px-1.5')} disabled={!editable} inputMode="numeric" value={e.numberIn.value ?? ''} onChange={(x) => E(e, (y) => { y.numberIn.value = intv(x.target.value); })} /> : '—'}</td>
              <td className="px-2 py-1.5 text-[11px] text-ink-500">{e.origin === 'manuel' ? 'Ajouté' : e.origin === 'tableau' ? 'Déduit des colonnes Entrée/Sortie' : <Prov f={e.type} />}
                {e.flags.filter((f) => f.startsWith('confirme')).length > 0 && <div className="text-emerald-700">Confirmé par le tableau des joueurs</div>}
                {e.flags.filter((f) => /contradiction|incertain|illisible|discordant|incomplet/.test(f)).map((f) => <div key={f} className="text-amber-800">{f.replace(/_/g, ' ')}</div>)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {editable && <Button size="sm" onClick={() => upd((d) => { const n = d.events.filter((x) => x.origin === 'manuel').length + 1; d.events.push({ id: `m${n}`, origin: 'manuel', include: true, flags: [], type: f0(null), minute: f0(null), side: f0(club), number: f0(null), name: f0(null), numberIn: f0(null), nameIn: f0(null) }); })}>Ajouter un événement</Button>}
      {off && off.length > 0 && <Card title="Événements déjà enregistrés pour ce match">
        <ul className="text-sm">{off.map((e) => <li key={e.id}>{e.minute ?? '?'}′ · {e.ours ? 'Club' : 'Adversaire'} · {EV[e.type]} · {e.player_full_name ?? e.player_name ?? '—'}{e.type === 'remplacement' ? ` → ${e.player_in_full_name ?? e.player_in_name ?? '?'}` : ''}</li>)}</ul>
      </Card>}
    </div>
  );
}

// ------------------------------------------------------------------ Historique, comparaison
function History({ v }: { v: any }) {
  return (
    <div className="space-y-3">
      <Card title="Validations">
        {!v.history.length ? <p className="text-sm text-ink-500">Aucune validation pour l’instant : aucune donnée n’a été enregistrée dans les statistiques.</p> :
          <ul className="text-sm">{v.history.map((h: any) => <li key={h.id}>{dtfr(h.at)} — {h.user_name} : {h.sections.map((s: string) => v.sections.find((x: any) => x.id === s)?.label ?? s).join(', ')}</li>)}</ul>}
      </Card>
      <Card title={`Corrections apportées à la lecture (${v.corrections.length})`}>
        {!v.corrections.length ? <p className="text-sm text-ink-500">Aucune correction.</p> :
          <table className="min-w-full text-xs"><thead className="text-ink-500"><tr><th className="text-left">Champ</th><th className="text-left">Lu</th><th className="text-left">Retenu</th></tr></thead>
            <tbody>{v.corrections.map((c: any, i: number) => <tr key={i} className="border-t border-stone-100"><td className="py-1 pr-2">{c.field}</td><td className="pr-2">{c.extracted == null ? '—' : String(c.extracted)}</td><td>{c.value == null ? '—' : String(c.value)}</td></tr>)}</tbody></table>}
      </Card>
      {v.related_imports.length > 0 && <Card title="Autres imports du même document ou du même match">
        <ul className="text-sm">{v.related_imports.map((r: any) => <li key={r.id}><Link className="text-brand-700 hover:underline" to={`/sport/feuilles/${r.id}`}>Import n°{r.id}</Link> — {STATUS[r.status]?.label} — {dtfr(r.created_at)}</li>)}</ul>
      </Card>}
      <p className="text-xs text-ink-500">Chaque dépôt, correction, rapprochement, acceptation et validation est inscrit au journal d’audit, avec l’auteur et la date.</p>
    </div>
  );
}

function ReplaceModal({ info, draft, onClose, onConfirm, busy }: { info: any; draft: Draft; onClose: () => void; onConfirm: () => void; busy: boolean }) {
  const ex = info.existing; const club = draft.club_side.value; const m = draft.match;
  const gf = club === 'home' ? m.score_home.value : m.score_away.value, ga = club === 'home' ? m.score_away.value : m.score_home.value;
  const mine = draft.players.filter((p) => p.side === club && p.decision?.kind !== 'ignore');
  const line = (label: string, a: ReactNode, b: ReactNode) => <tr className="border-t border-stone-100"><td className="py-1 pr-3 text-ink-500">{label}</td><td className="pr-3">{a}</td><td className={cx(String(a) !== String(b) && 'font-semibold text-amber-800')}>{b}</td></tr>;
  return (
    <Modal open onClose={onClose} wide title="Données déjà enregistrées pour ce match" footer={<><Button onClick={onClose}>Ne rien remplacer</Button><Button variant="danger" disabled={busy} onClick={onConfirm}>Remplacer par les données de la feuille</Button></>}>
      <p className="mb-3 text-sm">Ce match contient déjà des données officielles ({info.sections.map((s: string) => s === 'match' ? 'score et informations' : s === 'composition' ? 'composition' : 'événements').join(', ')}). Comparez avant de décider. En cas de remplacement, les anciennes valeurs restent conservées dans l’historique de validation et le journal d’audit.</p>
      <table className="min-w-full text-sm"><thead className="text-[11px] uppercase text-ink-500"><tr><th className="text-left">Élément</th><th className="text-left">Enregistré</th><th className="text-left">Feuille importée</th></tr></thead>
        <tbody>
          {line('Date', dfr(ex.match.match_date), dfr(m.date.value))}
          {line('Adversaire', ex.match.opponent, club === 'home' ? m.away_name.value : m.home_name.value)}
          {line('Score (club – adversaire)', ex.match.goals_for == null ? 'Non joué' : `${ex.match.goals_for} – ${ex.match.goals_against}`, `${gf ?? '?'} – ${ga ?? '?'}`)}
          {line('Joueurs', ex.appearances.length, mine.length)}
          {line('Titulaires', ex.appearances.filter((a: any) => a.starter).length, mine.filter((p) => p.starter.value).length)}
          {line('Événements', ex.events.length, draft.events.filter((e) => e.include).length)}
          {line('Origine', ex.match.data_origin === 'import_feuille' ? 'Import de feuille' : 'Saisie manuelle', 'Import de feuille')}
        </tbody></table>
    </Modal>
  );
}
