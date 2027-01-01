import { useEffect, useState } from 'react';
import { api, ApiError, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { DeleteLink } from '../lib/deletion';
import { ScopeNotice } from '../components/ScopeNotice';
import { useRef_, opts, invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Empty, Field, Modal, PageHeader, Select, Spinner, Stat, Tabs, inputCls, useConfirm, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { Link, useNavigate } from 'react-router-dom';
import { KpiInfo, kpiDisplay } from '../components/Kpi';
import { dfr, label, mad, pct, todayISO } from '../lib/format';

export default function Sport() {
  const [tab, setTab] = useState('synthese');
  return (
    <>
      <PageHeader title="Performance sportive" subtitle="Indicateurs sportifs reliés aux coûts ; les informations médicales restent réservées aux rôles habilités." />
      <ScopeNotice kind="sport" />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'synthese', label: 'Synthèse' }, { value: 'matchs', label: 'Matchs' }, { value: 'effectif', label: 'Effectif' }, { value: 'dispo', label: 'Disponibilité' }, { value: 'stats', label: 'Statistiques joueurs' }, { value: 'param', label: 'Compétitions et équipes' }]} />
      {tab === 'synthese' && <Synthese />}{tab === 'matchs' && <Matches />}{tab === 'effectif' && <Players />}{tab === 'dispo' && <Availability />}{tab === 'stats' && <PlayerStats />}{tab === 'param' && <TeamsComps />}
    </>
  );
}

function Synthese() {
  const { seasonId, month } = useApp();
  const teams = useRef_('/teams'); const [team, setTeam] = useState('');
  const k = useLoad(() => (seasonId ? api.get('/kpis' + qs({ season_id: seasonId, month, team_id: team })) : Promise.resolve(null)), [seasonId, month, team]);
  const costs = useLoad(() => (seasonId ? api.get('/sport/costs' + qs({ season_id: seasonId })) : Promise.resolve([])), [seasonId]);
  if (k.loading || !k.data) return <Spinner />;
  const items = k.data.items.filter((i: any) => i.definition.family === 'sportif');
  const s = k.data.sport.cumul;
  return (
    <div className="space-y-4">
      <Field label="Équipe de référence" className="max-w-xs"><Select value={team} onChange={setTeam} options={opts(teams)} placeholder="Équipe première (par défaut)" /></Field>
      {s?.doublons_probables > 0 && <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">⚠ {s.doublons_probables} match(s) semble(nt) saisi(s) deux fois (même date, même adversaire). Vérifiez l’onglet Matchs et supprimez le doublon.</div>}
      {s && <div className="grid grid-cols-3 gap-2 md:grid-cols-6"><Stat label="Matchs" value={s.matchs} /><Stat label="Victoires" value={s.victoires} /><Stat label="Nuls" value={s.nuls} /><Stat label="Défaites" value={s.defaites} /><Stat label="Points" value={s.points} hint="Victoire 3 · nul 1 · défaite 0" /><Stat label="Buts" value={`${s.buts_marques} – ${s.buts_encaisses}`} /></div>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {items.map((it: any) => (
          <div key={it.definition.code} className="rounded-lg border border-stone-200 bg-white p-3.5">
            <div className="flex justify-between gap-2"><span className="text-xs font-medium text-ink-500">{it.definition.name}</span><KpiInfo item={it} /></div>
            <div className={cx('mt-1 text-xl font-semibold tabular-nums', it.cumul.status !== 'ok' && 'text-sm text-amber-700')}>{kpiDisplay(it, 'cumul')}</div>
            <div className="text-[11px] text-ink-500">Mois : {kpiDisplay(it, 'mensuel')}{it.target ? ` · objectif ${it.target.value}` : ''}</div>
            {it.cumul.reason && <div className="mt-1 text-[11px] text-amber-800">{it.cumul.reason}</div>}
            {it.cumul.reserves?.map((r: string) => <div key={r} className="mt-1 text-[11px] text-amber-800">⚠ {r}</div>)}
          </div>
        ))}
      </div>
      <Card title="Coûts sportifs par activité — budget sportif prévu et réalisé (saison)" pad={false}>
        <table className="min-w-full text-sm"><thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-2 text-left">Activité (département)</th><th className="px-3 text-right">Budget</th><th className="px-3 text-right">Comptabilisé</th><th className="px-3 text-right">Taux</th></tr></thead>
          <tbody className="divide-y divide-stone-100">{(costs.data ?? []).filter((c: any) => c.budget || c.realise).map((c: any) => (
            <tr key={c.activite}><td className="px-3 py-1.5">{c.activite}</td><td className="px-3 text-right tabular-nums">{c.budget == null ? 'Non budgété' : mad(c.budget)}</td><td className="px-3 text-right tabular-nums">{mad(c.realise)}</td><td className="px-3 text-right tabular-nums">{c.budget ? pct(Math.round((c.realise / c.budget) * 10000) / 100) : '—'}</td></tr>
          ))}</tbody></table>
        <p className="px-3 py-2 text-xs text-ink-500">Périmètre : catégories de dépenses marquées « sport » dans les paramètres.</p>
      </Card>
    </div>
  );
}

function Matches() {
  const { seasonId, can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const comps = useRef_('/competitions'); const teams = useRef_('/teams');
  const list = useLoad(() => api.get('/matches' + qs({ season_id: seasonId })), [seasonId]);
  const [edit, setEdit] = useState<any>(null); const [sheet, setSheet] = useState<any>(null); const nav = useNavigate();
  const seasonComps = comps.filter((c) => c.season_id === seasonId);
  return (
    <>
      {can('sport.write') && <div className="mb-3 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => nav('/sport/feuilles?nouveau=1')}>Importer une feuille de match (PDF)</Button>
        <Button onClick={() => nav('/sport/feuilles')}>Imports en cours et historique</Button>
        <Button onClick={() => setEdit({ match_date: todayISO(), home: true, team_id: teams.find((t) => t.is_first_team)?.id ?? teams[0]?.id })}>Saisir un match à la main</Button>
      </div>}
      <DataTable deletable={{ entity: 'matches', onDone: list.reload }} rows={list.data ?? []} initialSort={{ key: 'match_date', dir: -1 }} onRowClick={(r) => setSheet(r)} columns={[
        { key: 'match_date', label: 'Date', render: (r) => dfr(r.match_date), className: 'whitespace-nowrap' }, { key: 'competition_name', label: 'Compétition', hideOnMobile: true }, { key: 'round', label: 'Journée', hideOnMobile: true },
        { key: 'opponent', label: 'Adversaire', render: (r) => `${r.home ? 'vs' : '@'} ${r.opponent}` },
        { key: 'score', label: 'Score', render: (r) => (r.goals_for == null ? <Badge tone="neutral">À jouer</Badge> : <span className={cx('font-semibold tabular-nums', r.goals_for > r.goals_against ? 'text-emerald-700' : r.goals_for < r.goals_against ? 'text-red-700' : '')}>{r.goals_for} – {r.goals_against}</span>) },
        { key: 'points', label: 'Résultat', align: 'right', render: (r) => (r.result ? <span className="whitespace-nowrap"><Badge tone={r.result === 'V' ? 'good' : r.result === 'N' ? 'neutral' : 'bad'}>{r.result === 'V' ? 'Victoire' : r.result === 'N' ? 'Nul' : 'Défaite'}</Badge> <span className="tabular-nums">{r.points} pt{r.points > 1 ? 's' : ''}</span>{r.doublon_probable && <Badge tone="warn">Doublon ?</Badge>}</span> : '—') },
        { key: 'minutes_complete', label: 'Feuille de match', render: (r) => (r.data_origin === 'import_feuille' ? <Badge tone="good">Importée ({r.players_count})</Badge> : r.minutes_complete ? <Badge tone="good">Complète ({r.players_count})</Badge> : r.goals_for != null ? <Badge tone="warn">Incomplète</Badge> : '—') },
        { key: 'e', label: '', render: (r) => can('sport.write') && <span className="flex gap-2"><button className="text-xs text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setEdit({ ...r, competition_label: seasonComps.find((c) => c.id === r.competition_id)?.name ?? '' }); }}>Modifier</button>
          </span> },
      ]} />
      {edit && <MatchForm initial={edit} comps={seasonComps} teams={teams} onClose={() => setEdit(null)} onSaved={() => { invalidateRefs('/competitions'); list.reload(); toast('Match enregistré.'); }} />}
      {sheet && <MatchSheet match={sheet} onClose={() => { setSheet(null); list.reload(); }} />}
    </>
  );
}

/** Saisie manuelle : la compétition se choisit dans la liste ou se tape (créée automatiquement si nouvelle). */
function MatchForm({ initial, comps, teams, onClose, onSaved }: { initial: any; comps: any[]; teams: any[]; onClose: () => void; onSaved: () => void }) {
  const { seasonId } = useApp();
  const [v, setV] = useState<any>({ ...initial, competition_label: initial.competition_label ?? '', goals_for: initial.goals_for ?? '', goals_against: initial.goals_against ?? '', duration: initial.duration ?? '' });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const label = (v.competition_label ?? '').trim();
  const existing = comps.find((c) => c.name.toLowerCase() === label.toLowerCase() && (!v.team_id || c.team_id === Number(v.team_id)));
  const set = (k: string, x: any) => setV({ ...v, [k]: x });
  const submit = async () => {
    setErr(null);
    if (!label) return setErr('Indiquez la compétition.');
    if (!v.match_date || !v.opponent?.trim()) return setErr('Date et adversaire obligatoires.');
    if ((v.goals_for === '') !== (v.goals_against === '')) return setErr('Saisissez les deux scores ou aucun.');
    const body = { match_date: v.match_date, opponent: v.opponent.trim(), home: v.home === true || v.home === 'true',
      goals_for: v.goals_for === '' ? null : Number(v.goals_for), goals_against: v.goals_against === '' ? null : Number(v.goals_against),
      round: v.round || null, venue: v.venue || null, referee: v.referee || null, duration: v.duration ? Number(v.duration) : null,
      ...(existing ? { competition_id: existing.id } : { competition_name: label, season_id: seasonId, team_id: v.team_id ? Number(v.team_id) : null }) };
    setBusy(true);
    try { if (initial.id) await api.put(`/matches/${initial.id}`, body); else await api.post('/matches', body); onSaved(); onClose(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={initial.id ? 'Modifier le match' : 'Nouveau match'} wide footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={busy} onClick={submit}>Enregistrer</Button></>}>
      {err && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Field label="Compétition *" className="col-span-2" help={label ? (existing ? `Compétition existante (${existing.team_name}).` : `Nouvelle compétition « ${label} » : elle sera créée pour la saison.`) : 'Choisissez dans la liste ou tapez un nouveau nom.'}>
          <input list="comp-list" className={inputCls} value={v.competition_label} onChange={(e) => set('competition_label', e.target.value)} placeholder="Ex. Championnat Division Amateur 2" />
          <datalist id="comp-list">{comps.map((c) => <option key={c.id} value={c.name}>{c.team_name}</option>)}</datalist>
        </Field>
        <Field label="Équipe du club"><Select value={v.team_id ?? ''} onChange={(x) => set('team_id', x)} options={teams.map((t) => ({ value: t.id, label: t.name }))} disabled={!!existing} /></Field>
        <Field label="Date *"><input type="date" className={inputCls} value={v.match_date} onChange={(e) => set('match_date', e.target.value)} /></Field>
        <Field label="Adversaire *" className="col-span-2"><input className={inputCls} value={v.opponent ?? ''} onChange={(e) => set('opponent', e.target.value)} /></Field>
        <Field label="Lieu"><Select value={String(v.home)} onChange={(x) => set('home', x === 'true')} options={[{ value: 'true', label: 'Domicile' }, { value: 'false', label: 'Extérieur' }]} /></Field>
        <Field label="Journée / tour"><input className={inputCls} value={v.round ?? ''} onChange={(e) => set('round', e.target.value)} /></Field>
        <Field label="Buts pour" help="Vide si non joué"><input inputMode="numeric" className={inputCls} value={v.goals_for} onChange={(e) => set('goals_for', e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Buts contre"><input inputMode="numeric" className={inputCls} value={v.goals_against} onChange={(e) => set('goals_against', e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Stade"><input className={inputCls} value={v.venue ?? ''} onChange={(e) => set('venue', e.target.value)} /></Field>
        <Field label="Arbitre"><input className={inputCls} value={v.referee ?? ''} onChange={(e) => set('referee', e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function MatchSheet({ match, onClose }: { match: any; onClose: () => void }) {
  const { can } = useApp(); const toast = useToast();
  const players = useRef_('/players');
  const d = useLoad(() => api.get(`/matches/${match.id}/appearances`), [match.id]);
  const [mins, setMins] = useState<Record<number, string>>({}); const [complete, setComplete] = useState(false); const [editing, setEditing] = useState(false);
  useEffect(() => { if (d.data) { setMins(Object.fromEntries(d.data.rows.map((r: any) => [r.player_id, String(r.minutes)]))); setComplete(d.data.match.minutes_complete); setEditing(!d.data.rows.length); } }, [d.data]);
  const roster = players.filter((p) => p.active && (p.team_id || mins[p.id]));
  const total = Object.values(mins).reduce((s, m) => s + (Number(m) || 0), 0);
  const ev = d.data?.events ?? [];
  const icon: Record<string, string> = { but: '⚽', but_penalty: '⚽ (pen.)', but_csc: '⚽ (csc)', carton_jaune: '🟨', carton_rouge: '🟥', remplacement: '⇄' };
  return (
    <Modal open onClose={onClose} title={`${match.home ? 'vs' : '@'} ${match.opponent} — ${dfr(match.match_date)}${match.goals_for != null ? ` (${match.goals_for}-${match.goals_against})` : ''}`} wide
      footer={<><DeleteLink entity="matches" id={match.id} label="Supprimer le match" className="text-sm text-red-700 hover:underline" onDone={onClose} />{d.data?.match.import_id ? <Link className="mr-auto text-sm text-brand-700 underline" to={`/sport/feuilles/${d.data.match.import_id}`}>Feuille de match importée (document original, corrections, validation)</Link>
          : d.data?.match.attachment_id ? <a className="mr-auto text-sm text-brand-700 underline" href={`/api/attachments/${d.data.match.attachment_id}`}>Feuille de match (PDF)</a>
          : can('sport.write') && <Link className="mr-auto text-sm text-brand-700 underline" to={`/sport/feuilles?nouveau=1&match=${match.id}`}>Importer la feuille de ce match (PDF)</Link>}
        {can('sport.write') && (editing ? <Button variant="primary" onClick={async () => {
          const rows = Object.entries(mins).filter(([, m]) => Number(m) > 0).map(([id, m]) => ({ player_id: Number(id), minutes: Number(m) }));
          try { await api.put(`/matches/${match.id}/appearances`, { rows, complete }); toast('Feuille enregistrée.'); onClose(); } catch (e) { toast(errorText(e), 'bad'); }
        }}>Enregistrer les minutes</Button> : <Button onClick={() => setEditing(true)}>Modifier les minutes</Button>)}</>}>
      {d.loading ? <Spinner /> : !editing ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_280px]">
          <table className="min-w-full text-sm"><thead className="text-[11px] uppercase text-ink-500"><tr><th className="py-1 text-left">N°</th><th className="text-left">Joueur</th><th className="text-right">Entrée</th><th className="text-right">Sortie</th><th className="text-right">Min.</th></tr></thead>
            <tbody className="divide-y divide-stone-100">{d.data.rows.map((r: any) => (
              <tr key={r.player_id} className={cx(!r.starter && 'text-ink-600')}><td className="py-1 tabular-nums">{r.shirt_number ?? '—'}</td><td>{r.full_name} {r.from_academy && <Badge tone="info">Formé</Badge>} {!r.starter && <span className="text-[11px] text-ink-400">remplaçant</span>}</td>
                <td className="text-right tabular-nums">{r.minute_in ?? (r.starter ? 0 : '—')}</td><td className="text-right tabular-nums">{r.minute_out ?? '—'}</td><td className="text-right font-semibold tabular-nums">{r.minutes || (r.starter ? 0 : '—')}</td></tr>
            ))}</tbody></table>
          <div>
            <div className="mb-1 text-xs font-semibold text-ink-600">Événements</div>
            {ev.length ? <ul className="space-y-1 text-sm">{ev.map((e: any) => <li key={e.id} className={cx(!e.ours && 'text-ink-500')}><span className="inline-block w-9 tabular-nums">{e.minute != null ? `${e.minute}'` : ''}</span>{icon[e.type]} {e.ours ? (e.player_full_name ?? e.player_name ?? '—') : `${e.player_name ?? ''} (adv.)`}{e.type === 'remplacement' && e.ours ? ` → ${e.player_in_full_name ?? e.player_in_name ?? '?'}` : ''}</li>)}</ul> : <p className="text-sm text-ink-500">Aucun événement enregistré.</p>}
            {(match.round || match.venue || match.referee) && <dl className="mt-3 space-y-0.5 text-xs text-ink-600">{match.round && <div>Journée : {match.round}</div>}{match.venue && <div>Stade : {match.venue}</div>}{match.referee && <div>Arbitre : {match.referee}</div>}</dl>}
          </div>
        </div>
      ) : (
        <>
          <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={complete} onChange={(e) => setComplete(e.target.checked)} disabled={!can('sport.write')} /> Feuille complète (tous les joueurs ayant joué sont saisis) — seules les feuilles complètes entrent dans le calcul de la part des jeunes.</label>
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            {roster.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 border-b border-stone-100 py-1 text-sm">
                <span>{p.full_name} {p.from_academy && <Badge tone="info">Formé au club</Badge>}</span>
                <input inputMode="numeric" aria-label={`Minutes ${p.full_name}`} className={inputCls + ' h-7 w-16 text-right'} value={mins[p.id] ?? ''} disabled={!can('sport.write')} onChange={(e) => setMins({ ...mins, [p.id]: e.target.value.replace(/\D/g, '') })} />
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-500">Total des minutes saisies : {total}. Astuce : importez plutôt la feuille de match PDF, les minutes sont alors calculées automatiquement.</p>
        </>
      )}
    </Modal>
  );
}

function PlayerStats() {
  const { seasonId } = useApp(); const teams = useRef_('/teams'); const [team, setTeam] = useState('');
  const d = useLoad(() => api.get('/players/stats' + qs({ season_id: seasonId, team_id: team })), [seasonId, team]);
  return (
    <DataTable rows={d.data ?? []} initialSort={{ key: 'minutes', dir: -1 }} toolbar={<Select className="w-52" value={team} onChange={setTeam} options={opts(teams)} placeholder="Toutes les équipes" />}
      empty="Aucune participation enregistrée pour la saison : importez ou saisissez les feuilles de match."
      columns={[
        { key: 'full_name', label: 'Joueur', render: (r) => <span>{r.full_name} {r.from_academy && <Badge tone="info">Formé</Badge>}</span> }, { key: 'position', label: 'Poste', hideOnMobile: true },
        { key: 'convocations', label: 'Feuilles', align: 'right' }, { key: 'titularisations', label: 'Titulaire', align: 'right' }, { key: 'entrees', label: 'Entrées', align: 'right' },
        { key: 'minutes', label: 'Minutes', align: 'right' }, { key: 'buts', label: 'Buts', align: 'right' },
        { key: 'cartons_jaunes', label: 'CJ', align: 'right' }, { key: 'cartons_rouges', label: 'CR', align: 'right' },
      ]} />
  );
}

function Players() {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const list = useLoad(() => api.get('/players'), []);
  const teams = useRef_('/teams'); const ycats = useRef_('/youth-categories');
  const [edit, setEdit] = useState<any>(null); const [scope, setScope] = useState('team');
  const dups = useLoad(() => api.get('/players/duplicates'), []); const [merging, setMerging] = useState(false);
  const reloadAll = () => { invalidateRefs('/players'); list.reload(); dups.reload(); };
  const rows = (list.data ?? []).filter((p: any) => (scope === 'team' ? p.team_id : scope === 'youth' ? p.youth_category_id && !p.team_id : true));
  const fields: FieldSpec[] = [
    { name: 'full_name', label: 'Nom complet', required: true }, { name: 'birth_year', label: 'Année de naissance', type: 'number', half: true }, { name: 'position', label: 'Poste', half: true },
    { name: 'team_id', label: 'Équipe', type: 'select', options: opts(teams), half: true }, { name: 'youth_category_id', label: "Catégorie d'âge (formation)", type: 'select', options: opts(ycats), half: true },
    { name: 'from_academy', label: 'Issu de la formation du club', type: 'checkbox', half: true }, { name: 'active', label: 'Actif', type: 'checkbox', half: true },
    { name: 'joined_on', label: 'Arrivé le', type: 'date', half: true }, { name: 'left_on', label: 'Parti le', type: 'date', half: true },
  ];
  return (
    <>
      {(dups.data ?? []).length > 0 && <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        <span>⚠ {(dups.data ?? []).length} joueur(s) figurent plusieurs fois dans l’effectif (même nom ou même licence).</span>
        {(can('sport.write') || can('youth.write')) && <Button size="sm" onClick={() => setMerging(true)}>Vérifier et fusionner les doublons</Button>}
      </div>}
      {merging && <MergeDuplicates groups={dups.data ?? []} onClose={() => setMerging(false)} onDone={reloadAll} />}
      <DataTable deletable={{ entity: 'players', onDone: reloadAll }} rows={rows} onRowClick={can('sport.write') || can('youth.write') ? setEdit : undefined}
        toolbar={<><Select className="w-48" value={scope} onChange={setScope} options={[{ value: 'team', label: 'Joueurs en équipe' }, { value: 'youth', label: 'Jeunes en formation' }, { value: 'all', label: 'Tous' }]} />
          {(can('sport.write') || can('youth.write')) && <Button variant="primary" onClick={() => setEdit({ active: true })}>Nouveau joueur</Button>}</>}
        columns={[{ key: 'full_name', label: 'Joueur' }, { key: 'position', label: 'Poste' }, { key: 'team_name', label: 'Équipe' }, { key: 'youth_category_name', label: 'Catégorie' }, { key: 'birth_year', label: 'Naissance', hideOnMobile: true },
          { key: 'from_academy', label: 'Formé au club', render: (r) => (r.from_academy ? <Badge tone="info">Oui</Badge> : 'Non') }, { key: 'active', label: 'Statut', render: (r) => <Badge tone={r.active ? 'good' : 'neutral'}>{r.active ? 'Actif' : 'Inactif'}</Badge> },
        ]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier le joueur' : 'Nouveau joueur'} fields={fields} initial={edit}
        onSubmit={async (p) => {
          if (edit.id) await api.put(`/players/${edit.id}`, p);
          else try { await api.post('/players', p); } catch (e) {
            if (!(e instanceof ApiError && e.details?.code === 'doublon')) throw e;
            if (!(await confirm({ title: 'Joueur déjà dans l’effectif', message: `${e.message} Créer quand même une seconde fiche (homonyme) ?`, confirmLabel: 'Créer quand même' })).ok) return;
            await api.post('/players', { ...p, allow_duplicate: true });
          }
          toast('Joueur enregistré.'); reloadAll();
        }} />
    </>
  );
}

/** Fusion explicite des fiches en double : l'utilisateur choisit la fiche conservée ; matchs, événements et présences y sont rattachés. */
function MergeDuplicates({ groups: initial, onClose, onDone }: { groups: any[][]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const confirm = useConfirm();
  const [groups] = useState(initial);   // liste figée pendant la fusion (la liste rechargée ne décale pas les groupes)
  const best = (g: any[]) => [...g].sort((a, b) => b.participations - a.participations || a.id - b.id)[0].id;
  const [keep, setKeep] = useState<Record<number, number>>(() => Object.fromEntries(groups.map((g, i) => [i, best(g)])));
  const [done, setDone] = useState<Set<number>>(new Set()); const [busy, setBusy] = useState(false);
  const merge = async (i: number) => {
    const g = groups[i]; const k = g.find((p) => p.id === keep[i]); const others = g.filter((p) => p.id !== keep[i]);
    if (!(await confirm({ title: 'Fusionner les fiches', confirmLabel: 'Fusionner', message: <>Les matchs, événements, présences et évaluations de {others.map((o) => `« ${o.full_name} » (fiche n°${o.id})`).join(', ')} seront rattachés à « {k.full_name} » (fiche n°{k.id}). La fiche en double part à la corbeille. Vérifiez qu’il s’agit bien du même joueur.</> })).ok) return;
    setBusy(true);
    try { for (const o of others) await api.post(`/players/${o.id}/merge`, { into: k.id }); setDone(new Set([...done, i])); toast('Fiches fusionnées.'); onDone(); }
    catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); }
  };
  const mergeAll = async () => {
    const todo = groups.map((g, i) => ({ g, i })).filter((x) => !done.has(x.i));
    if (!(await confirm({ title: 'Fusionner tous les groupes', confirmLabel: `Fusionner ${todo.length} groupe(s)`, message: <>Pour chaque groupe, la fiche cochée est conservée et reçoit les matchs, événements et présences des autres fiches, qui partent à la corbeille. Vérifiez la liste avant de confirmer.</> })).ok) return;
    setBusy(true); const ok = new Set(done);
    try { for (const { g, i } of todo) { for (const o of g.filter((p) => p.id !== keep[i])) await api.post(`/players/${o.id}/merge`, { into: keep[i] }); ok.add(i); } toast(`${todo.length} groupe(s) fusionné(s).`); }
    catch (e) { toast(errorText(e), 'bad'); } finally { setDone(ok); setBusy(false); onDone(); }
  };
  return (
    <Modal open wide onClose={onClose} title="Joueurs en double" footer={<>{groups.length > 1 && done.size < groups.length && <Button variant="primary" disabled={busy} onClick={mergeAll}>Fusionner tous les groupes</Button>}<Button onClick={onClose}>Fermer</Button></>}>
      <p className="mb-3 text-sm text-ink-600">Pour chaque groupe, choisissez la fiche à conserver, puis fusionnez. Rien n’est fusionné sans votre confirmation : deux homonymes peuvent être deux joueurs différents.</p>
      <div className="space-y-3">{groups.map((g, i) => (
        <div key={i} className={cx('rounded-md border p-3', done.has(i) ? 'border-emerald-200 bg-emerald-50' : 'border-stone-200')}>
          <ul className="space-y-1 text-sm">{g.map((p) => <li key={p.id}><label className="flex items-center gap-2">
            <input type="radio" disabled={done.has(i)} checked={keep[i] === p.id} onChange={() => setKeep({ ...keep, [i]: p.id })} />
            <span className="font-medium">{p.full_name}</span><span className="text-xs text-ink-500">fiche n°{p.id}{p.license_number ? ` · licence ${p.license_number}` : ''}{p.team_name ? ` · ${p.team_name}` : ''} · {p.participations} match(s)</span>
          </label></li>)}</ul>
          <div className="mt-2 text-right">{done.has(i) ? <Badge tone="good">Fusionné</Badge> : <Button size="sm" variant="primary" disabled={busy} onClick={() => merge(i)}>Fusionner ce groupe</Button>}</div>
        </div>))}
      </div>
    </Modal>
  );
}

function Availability() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/availability'), []); const players = useRef_('/players');
  const [adding, setAdding] = useState(false);
  const med = can('medical.read');
  const today = todayISO();
  return (
    <>
      {can('sport.write') && <Button variant="primary" className="mb-3" onClick={() => setAdding(true)}>Déclarer une indisponibilité</Button>}
      <DataTable deletable={{ entity: 'availability', onDone: list.reload }} rows={list.data ?? []} columns={[
        { key: 'full_name', label: 'Joueur' }, { key: 'status', label: 'Motif', render: (r) => label(r.status) }, { key: 'start_date', label: 'Du', render: (r) => dfr(r.start_date) },
        { key: 'end_date', label: 'Au', render: (r) => (r.end_date ? dfr(r.end_date) : <Badge tone="warn">En cours</Badge>) },
        ...(med ? [{ key: 'medical_note', label: 'Note médicale (confidentielle)' }] : []),
        { key: 'x', label: '', render: (r: any) => can('sport.write') && !r.end_date && <button className="text-xs text-brand-700 hover:underline" onClick={async () => { await api.put(`/availability/${r.id}`, { end_date: today }); toast('Retour enregistré.'); list.reload(); }}>Clore aujourd'hui</button> },
      ]} />
      {!med && <p className="mt-2 text-xs text-ink-500">Les notes médicales ne sont pas affichées pour votre rôle.</p>}
      <FormModal open={adding} onClose={() => setAdding(false)} title="Indisponibilité" initial={{ start_date: today }} fields={[
        { name: 'player_id', label: 'Joueur', type: 'select', required: true, options: opts(players.filter((p) => p.active), 'full_name') },
        { name: 'status', label: 'Motif', type: 'select', required: true, half: true, options: [{ value: 'indisponible', label: 'Indisponible' }, { value: 'suspendu', label: 'Suspendu' }, { value: 'autre', label: 'Autre' }] },
        { name: 'start_date', label: 'Du', type: 'date', required: true, half: true }, { name: 'end_date', label: 'Au (si connu)', type: 'date', half: true },
        ...(med ? [{ name: 'medical_note', label: 'Note médicale (visible des seuls rôles habilités)', type: 'textarea' as const }] : []),
      ]} onSubmit={async (p) => { await api.post('/availability', p); toast('Indisponibilité enregistrée.'); list.reload(); }} />
    </>
  );
}

function TeamsComps() {
  const { seasonId, seasons, can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const depsRef = useRef_('/departments');
  const teams = useLoad(() => api.get('/teams'), []); const comps = useLoad(() => api.get('/competitions' + qs({ season_id: seasonId })), [seasonId]);
  const [t, setT] = useState<any>(null); const [c, setC] = useState<any>(null);
  const TYPES = [['championnat', 'Championnat'], ['coupe', 'Coupe'], ['amical', 'Match amical'], ['tournoi', 'Tournoi'], ['autre', 'Autre']].map(([value, label]) => ({ value, label }));
  const compFields: FieldSpec[] = [
    { name: 'name', label: 'Nom de la compétition', required: true, help: 'Ex. Championnat Division Amateur 2 — Ligue Souss-Massa' },
    { name: 'type', label: 'Type', type: 'select', required: true, half: true, options: TYPES },
    { name: 'team_id', label: 'Équipe du club', type: 'select', required: true, half: true, options: opts(teams.data ?? []) },
    { name: 'season_id', label: 'Saison', type: 'select', required: true, half: true, options: seasons.map((s) => ({ value: s.id, label: s.label })) },
    { name: 'category', label: 'Catégorie', half: true, placeholder: 'Seniors, U19, Féminines…' },
    { name: 'division', label: 'Division / groupe / poule', half: true }, { name: 'organizer', label: 'Organisateur', half: true, placeholder: 'FRMF, LNFA, Ligue régionale…' },
    { name: 'match_duration', label: 'Durée d\'un match (minutes)', type: 'number', half: true, help: '90 en seniors ; souvent moins chez les jeunes' },
    { name: 'start_date', label: 'Début', type: 'date', half: true }, { name: 'end_date', label: 'Fin', type: 'date', half: true },
    { name: 'notes', label: 'Notes (règlement, contacts…)', type: 'textarea' },
  ];
  const openComp = (x: any) => setC({ type: 'championnat', match_duration: 90, ...x });
  return (
    <div className="space-y-4">
      <Card title="Compétitions de la saison" actions={can('sport.write') && <Button size="sm" variant="primary" onClick={() => openComp({ season_id: seasonId, team_id: (teams.data ?? []).find((x: any) => x.is_first_team)?.id })}>Nouvelle compétition</Button>} pad={false}>
        <DataTable deletable={{ entity: 'competitions', onDone: () => { invalidateRefs('/competitions'); comps.reload(); } }} rows={comps.data ?? []} searchable={false} onRowClick={can('sport.write') ? openComp : undefined} empty="Aucune compétition pour cette saison."
          columns={[
            { key: 'name', label: 'Compétition', render: (r) => <span><span className="font-medium">{r.name}</span>{r.sheet_names?.length > 0 && <span className="block text-[11px] text-ink-500">Lu sur les feuilles : {r.sheet_names.join(' · ')}</span>}</span> },
            { key: 'type', label: 'Type', render: (r) => TYPES.find((x) => x.value === r.type)?.label }, { key: 'team_name', label: 'Équipe' },
            { key: 'category', label: 'Catégorie', hideOnMobile: true }, { key: 'division', label: 'Division', hideOnMobile: true }, { key: 'organizer', label: 'Organisateur', hideOnMobile: true },
            { key: 'match_duration', label: 'Durée', align: 'right', render: (r) => `${r.match_duration} min` },
            { key: 'matches_count', label: 'Matchs', align: 'right', render: (r) => `${r.played_count} / ${r.matches_count}` },
          ]} />
      </Card>
      <Card title="Équipes du club" actions={can('sport.write') && <Button size="sm" onClick={() => setT({})}>Ajouter</Button>}>
        <ul className="divide-y divide-stone-100 text-sm">{(teams.data ?? []).map((x: any) => <li key={x.id} className="flex justify-between py-1.5"><span>{x.name} {x.is_first_team && <Badge tone="info">Référence des KPI</Badge>}{x.department_name && <span className="ml-1 text-xs text-ink-500">· {x.department_name}</span>}</span>{can('sport.write') && <span className="flex gap-3"><button className="text-xs text-brand-700" onClick={() => setT(x)}>Modifier</button><DeleteLink entity="teams" id={x.id} onDone={() => { invalidateRefs('/teams'); teams.reload(); }} /></span>}</li>)}</ul>
      </Card>
      <FormModal open={!!t} onClose={() => setT(null)} title="Équipe" initial={t} fields={[{ name: 'name', label: 'Nom', required: true }, { name: 'department_id', label: 'Département', type: 'select', options: opts(depsRef), help: 'Permet de limiter l’accès d’un utilisateur aux équipes de son département.' }, { name: 'is_first_team', label: 'Équipe de référence pour les KPI', type: 'checkbox' }]}
        onSubmit={async (p) => { if (t.id) await api.put(`/teams/${t.id}`, p); else await api.post('/teams', p); toast('Équipe enregistrée.'); invalidateRefs('/teams'); teams.reload(); }} />
      <FormModal open={!!c} onClose={() => setC(null)} title={c?.id ? 'Modifier la compétition' : 'Nouvelle compétition'} initial={c} fields={compFields} wide
        onSubmit={async (p) => {
          const body = { ...p, match_duration: p.match_duration ?? 90 };
          if (c.id) await api.put(`/competitions/${c.id}`, body); else await api.post('/competitions', body);
          toast('Compétition enregistrée.'); invalidateRefs('/competitions'); comps.reload();
        }} />
    </div>
  );
}
