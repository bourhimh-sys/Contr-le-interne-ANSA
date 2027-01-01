import { useEffect, useState } from 'react';
import { api, errorText, qs } from '../lib/api';
import { ScopeNotice } from '../components/ScopeNotice';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { useRef_, opts, invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Empty, Field, Modal, PageHeader, Select, Spinner, Tabs, useConfirm, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FieldSpec, FormModal } from '../components/FormModal';
import { KpiInfo, kpiDisplay } from '../components/Kpi';
import { dfr, label, mad, num, todayISO } from '../lib/format';

export default function Youth() {
  const [tab, setTab] = useState('synthese');
  return (
    <>
      <PageHeader title="Formation des jeunes" subtitle="Effectifs, présences, coûts et promotions. Aucun revenu futur n'est présumé pour un joueur formé." />
      <ScopeNotice kind="formation" />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'synthese', label: 'Synthèse' }, { value: 'presences', label: 'Présences' }, { value: 'evaluations', label: 'Évaluations' }, { value: 'mouvements', label: 'Promotions et mouvements' }, { value: 'categories', label: "Catégories d'âge" }]} />
      {tab === 'synthese' && <Synthese />}{tab === 'presences' && <Sessions />}{tab === 'evaluations' && <Evaluations />}{tab === 'mouvements' && <Moves />}{tab === 'categories' && <Categories />}
    </>
  );
}

function Synthese() {
  const { seasonId, month, season } = useApp();
  const [refDef, setRefDef] = useState('debut_periode');
  const k = useLoad(() => (seasonId ? api.get('/kpis' + qs({ season_id: seasonId, month, ref_def: refDef })) : Promise.resolve(null)), [seasonId, month, refDef]);
  const costs = useLoad(() => (seasonId ? api.get('/youth/costs' + qs({ season_id: seasonId })) : Promise.resolve(null)), [seasonId]);
  const cats = useRef_('/categories');
  const transferCats = cats.filter((c) => c.kind === 'recette' && c.is_transfer).map((c) => c.id);
  const tr = useLoad(() => (season && transferCats.length ? Promise.all(transferCats.map((id) => api.get('/revenues' + qs({ category_id: id, from: season.start_date, to: season.end_date })))).then((x) => x.flat()) : Promise.resolve([])), [season?.id, transferCats.join(',')]);
  if (k.loading || !k.data) return <Spinner />;
  const items = k.data.items.filter((i: any) => i.definition.family === 'formation');
  return (
    <div className="space-y-4">
      <Field label="Définition de l'effectif de référence (taux de promotion)" className="max-w-sm"><Select value={refDef} onChange={setRefDef} options={[{ value: 'debut_periode', label: 'Effectif au début de la période' }, { value: 'moyen', label: 'Effectif moyen mensuel' }]} /></Field>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {items.map((it: any) => (
          <div key={it.definition.code} className="rounded-lg border border-stone-200 bg-white p-3.5">
            <div className="flex justify-between"><span className="text-xs font-medium text-ink-500">{it.definition.name}</span><KpiInfo item={it} /></div>
            <div className={cx('mt-1 text-xl font-semibold tabular-nums', it.cumul.status !== 'ok' && 'text-sm text-amber-700')}>{kpiDisplay(it, 'cumul')}</div>
            <div className="text-[11px] text-ink-500">Mois : {kpiDisplay(it, 'mensuel')}{it.target ? ` · objectif ${it.target.value}` : ''}</div>
            {it.cumul.details?.definition_effectif_reference && <div className="mt-1 text-[11px] text-ink-500">Référence : {it.cumul.details.definition_effectif_reference} ({num(it.cumul.details.effectif_reference)})</div>}
            {it.cumul.reason && <div className="mt-1 text-[11px] text-amber-800">{it.cumul.reason}</div>}
          </div>
        ))}
      </div>
      <Card title="Coûts par catégorie d'âge (saison à date)" pad={false}>
        {costs.loading ? <Spinner /> : !costs.data?.rows.length ? <div className="p-4"><Empty>Aucune catégorie d'âge.</Empty></div> : (
          <table className="min-w-full text-sm"><thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-2 text-left">Catégorie</th><th className="px-3 text-right">Effectif moyen</th><th className="px-3 text-right">Budget (département lié)</th><th className="px-3 text-right">Réalisé</th><th className="px-3 text-right">Coût par joueur</th></tr></thead>
            <tbody className="divide-y divide-stone-100">{costs.data.rows.map((r: any) => (
              <tr key={r.categorie}><td className="px-3 py-1.5">{r.categorie}</td><td className="px-3 text-right tabular-nums">{num(r.effectif_moyen)}</td><td className="px-3 text-right tabular-nums">{r.budget_partage ? <span className="text-xs text-ink-500">Budget commun au département</span> : r.budget_cents == null ? '—' : mad(r.budget_cents)}</td><td className="px-3 text-right tabular-nums">{mad(r.realise_cents)}</td>
                <td className="px-3 text-right tabular-nums">{r.cout_par_joueur == null ? <span className="text-xs text-amber-700">{r.operations ? 'Non calculable' : 'Données manquantes'}</span> : `${num(r.cout_par_joueur, 0)} MAD`}</td></tr>
            ))}</tbody></table>
        )}
        <p className="px-3 py-2 text-xs text-ink-500">Réalisé : dépenses comptabilisées rattachées à la catégorie d'âge. Le budget provient des lignes du département lié à la catégorie ; lorsqu'un département est partagé par plusieurs catégories, son budget n'est pas réparti arbitrairement (voir Budget / réalisé par département).</p>
      </Card>
      <Card title="Revenus liés aux transferts (enregistrés séparément)">
        {!transferCats.length ? <p className="text-sm text-ink-500">Aucune catégorie de recette marquée « transfert ».</p> : (tr.data ?? []).length === 0 ? <p className="text-sm text-ink-500">Aucun revenu de transfert enregistré sur la saison.</p> :
          <ul className="text-sm">{tr.data!.map((r: any) => <li key={r.id} className="flex justify-between border-b border-stone-100 py-1"><span>{r.reference} · {r.third_party_name ?? '—'} · {dfr(r.op_date)}</span><span className="tabular-nums">{mad(r.due_cents ?? r.planned_cents)} <Badge status={r.status} /></span></li>)}</ul>}
      </Card>
    </div>
  );
}

function Sessions() {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const ycats = useRef_('/youth-categories'); const [cat, setCat] = useState('');
  const list = useLoad(() => api.get('/sessions' + qs({ youth_category_id: cat })), [cat]);
  const [adding, setAdding] = useState(false); const [att, setAtt] = useState<any>(null);
  return (
    <>
      <DataTable deletable={{ entity: 'training_sessions', onDone: list.reload }} rows={list.data ?? []} initialSort={{ key: 'session_date', dir: -1 }} onRowClick={setAtt}
        toolbar={<><Select className="w-48" value={cat} onChange={setCat} options={opts(ycats)} placeholder="Toutes catégories" />{can('youth.write') && <Button variant="primary" onClick={() => setAdding(true)}>Nouvelle séance</Button>}</>}
        columns={[{ key: 'session_date', label: 'Date', render: (r) => dfr(r.session_date) }, { key: 'category_name', label: 'Catégorie' }, { key: 'theme', label: 'Thème' },
          { key: 'present', label: 'Présences', align: 'right', render: (r) => (r.expected ? `${r.present} / ${r.expected} (${num((r.present / r.expected) * 100, 0)} %)` : <Badge tone="warn">Feuille non saisie</Badge>) },
        ]} />
      <FormModal open={adding} onClose={() => setAdding(false)} title="Nouvelle séance" initial={{ session_date: todayISO(), youth_category_id: cat }} fields={[
        { name: 'youth_category_id', label: 'Catégorie', type: 'select', required: true, options: opts(ycats) }, { name: 'session_date', label: 'Date', type: 'date', required: true, half: true }, { name: 'theme', label: 'Thème', half: true }]}
        onSubmit={async (p) => { await api.post('/sessions', p); toast('Séance créée.'); list.reload(); }} />
      {att && <AttendanceSheet session={att} onClose={() => { setAtt(null); list.reload(); }} />}
    </>
  );
}

function AttendanceSheet({ session, onClose }: { session: any; onClose: () => void }) {
  const { can } = useApp(); const toast = useToast();
  const d = useLoad(() => api.get(`/sessions/${session.id}/attendance`), [session.id]);
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { if (d.data) setRows(d.data.rows.map((r: any) => ({ ...r, present: r.present ?? true }))); }, [d.data]);
  return (
    <Modal open onClose={onClose} title={`Présences — ${session.category_name} · ${dfr(session.session_date)}`} footer={can('youth.write') && <Button variant="primary" onClick={async () => {
      try { await api.put(`/sessions/${session.id}/attendance`, { rows: rows.map((r) => ({ player_id: r.player_id, present: r.present })) }); toast('Présences enregistrées.'); onClose(); } catch (e) { toast(errorText(e), 'bad'); }
    }}>Enregistrer</Button>}>
      {d.loading ? <Spinner /> : !rows.length ? <Empty>Aucun joueur actif dans cette catégorie.</Empty> : (
        <ul className="divide-y divide-stone-100 text-sm">{rows.map((r, i) => (
          <li key={r.player_id} className="flex items-center justify-between py-1.5"><span>{r.full_name}</span>
            <label className="flex items-center gap-2"><input type="checkbox" checked={r.present} disabled={!can('youth.write')} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, present: e.target.checked } : x)))} />{r.present ? 'Présent' : 'Absent'}</label></li>
        ))}</ul>
      )}
      <p className="mt-2 text-xs text-ink-500">Chaque joueur listé compte comme une présence attendue. {d.data && !d.data.rows.some((r: any) => r.present != null) && 'Feuille non encore saisie : tous les joueurs sont pré-cochés présents.'}</p>
    </Modal>
  );
}

function Evaluations() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/evaluations'), []); const players = useRef_('/players');
  const [adding, setAdding] = useState(false);
  return (
    <>
      <DataTable deletable={{ entity: 'evaluations', onDone: list.reload }} rows={list.data ?? []} initialSort={{ key: 'eval_date', dir: -1 }} toolbar={can('youth.write') && <Button variant="primary" onClick={() => setAdding(true)}>Nouvelle évaluation</Button>}
        columns={[{ key: 'eval_date', label: 'Date', render: (r) => dfr(r.eval_date) }, { key: 'full_name', label: 'Joueur' }, { key: 'category_name', label: 'Catégorie' }, { key: 'score', label: 'Note /20', align: 'right', render: (r) => num(r.score, 1) }, { key: 'evaluator', label: 'Évaluateur' }, { key: 'comment', label: 'Commentaire' }]} />
      <FormModal open={adding} onClose={() => setAdding(false)} title="Évaluation de progression" initial={{ eval_date: todayISO() }} fields={[
        { name: 'player_id', label: 'Joueur', type: 'select', required: true, options: opts(players.filter((p) => p.youth_category_id), 'full_name') },
        { name: 'eval_date', label: 'Date', type: 'date', required: true, half: true }, { name: 'score', label: 'Note sur 20', type: 'number', step: '0.5', half: true },
        { name: 'evaluator', label: 'Évaluateur' }, { name: 'comment', label: 'Commentaire', type: 'textarea' }]}
        onSubmit={async (p) => { await api.post('/evaluations', p); toast('Évaluation enregistrée.'); list.reload(); }} />
    </>
  );
}

function Moves() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/player-moves'), []); const players = useRef_('/players'); const teams = useRef_('/teams'); const ycats = useRef_('/youth-categories');
  const [adding, setAdding] = useState(false);
  const fields: FieldSpec[] = [
    { name: 'player_id', label: 'Joueur', type: 'select', required: true, options: opts(players, 'full_name') },
    { name: 'type', label: 'Type', type: 'select', required: true, half: true, options: ['promotion_equipe_premiere', 'changement_categorie', 'depart', 'arrivee'].map((t) => ({ value: t, label: ({ promotion_equipe_premiere: 'Promotion en équipe première', changement_categorie: 'Changement de catégorie', depart: 'Départ', arrivee: 'Arrivée' } as any)[t] })) },
    { name: 'move_date', label: 'Date', type: 'date', required: true, half: true }, { name: 'from_label', label: 'De', half: true }, { name: 'to_label', label: 'Vers', half: true },
    { name: 'new_team_id', label: "Rattacher à l'équipe", type: 'select', options: opts(teams), showIf: (v) => v.type === 'promotion_equipe_premiere' },
    { name: 'new_youth_category_id', label: 'Nouvelle catégorie', type: 'select', options: opts(ycats), showIf: (v) => v.type === 'changement_categorie' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];
  return (
    <>
      <DataTable deletable={{ entity: 'player_moves', onDone: () => { invalidateRefs('/players'); list.reload(); } }} rows={list.data ?? []} initialSort={{ key: 'move_date', dir: -1 }} toolbar={can('youth.write') && <Button variant="primary" onClick={() => setAdding(true)}>Enregistrer un mouvement</Button>}
        columns={[{ key: 'move_date', label: 'Date', render: (r) => dfr(r.move_date) }, { key: 'full_name', label: 'Joueur' }, { key: 'type', label: 'Type', render: (r) => <Badge tone={r.type === 'promotion_equipe_premiere' ? 'good' : 'neutral'}>{label(r.type).replace(/_/g, ' ')}</Badge> }, { key: 'from_label', label: 'De' }, { key: 'to_label', label: 'Vers' }, { key: 'notes', label: 'Notes' }]} />
      <FormModal open={adding} onClose={() => setAdding(false)} title="Mouvement de joueur" initial={{ move_date: todayISO() }} fields={fields}
        onSubmit={async (p) => { await api.post('/player-moves', p); toast('Mouvement enregistré.'); invalidateRefs('/players'); list.reload(); }} />
    </>
  );
}

function Categories() {
  const { can } = useApp(); const toast = useToast();
  const list = useLoad(() => api.get('/youth-categories'), []); const deps = useRef_('/departments');
  const [edit, setEdit] = useState<any>(null);
  return (
    <>
      {can('youth.write') && <Button variant="primary" className="mb-3" onClick={() => setEdit({})}>Nouvelle catégorie</Button>}
      <DataTable deletable={{ entity: 'youth_categories', onDone: () => { invalidateRefs('/youth-categories'); list.reload(); } }} rows={list.data ?? []} searchable={false} onRowClick={can('youth.write') ? setEdit : undefined} columns={[{ key: 'name', label: 'Catégorie' }, { key: 'age', label: 'Âges', render: (r) => `${r.age_min ?? '?'} – ${r.age_max ?? '?'} ans` }, { key: 'effectif', label: 'Effectif actif', align: 'right' }, { key: 'department_name', label: 'Département budgétaire' }]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title="Catégorie d'âge" initial={edit} fields={[{ name: 'name', label: 'Nom (ex. U17)', required: true }, { name: 'age_min', label: 'Âge minimum', type: 'number', half: true }, { name: 'age_max', label: 'Âge maximum', type: 'number', half: true },
        { name: 'department_id', label: 'Département budgétaire lié', type: 'select', options: opts(deps) }]}
        onSubmit={async (p) => { if (edit.id) await api.put(`/youth-categories/${edit.id}`, p); else await api.post('/youth-categories', p); toast('Catégorie enregistrée.'); invalidateRefs('/youth-categories'); list.reload(); }} />
    </>
  );
}
