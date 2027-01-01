import { useState } from 'react';
import { api, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { useRef_, opts } from '../lib/refs';
import { LinkedDecisions } from './Archives';
import { Badge, Button, Card, ErrorBox, Field, Modal, PageHeader, Select, Spinner, Tabs, inputCls, useConfirm, cx } from '../components/ui';
import { KpiInfo, VarianceCell, kpiDisplay, periodLabel } from '../components/Kpi';
import { dfr, dtfr, label, mad, monthLabel, num } from '../lib/format';

const FAMILIES = [{ value: 'financier', label: 'Financiers' }, { value: 'sportif', label: 'Sportifs' }, { value: 'formation', label: 'Formation' }, { value: 'gouvernance', label: 'Gouvernance' }];

export default function Kpis() {
  const { seasonId, month, can, season } = useApp();
  const [family, setFamily] = useState('financier');
  const [dep, setDep] = useState(''); const [refDef, setRefDef] = useState('debut_periode');
  const deps = useRef_('/departments');
  const d = useLoad(() => (seasonId ? api.get('/kpis' + qs({ season_id: seasonId, month, department_id: dep, ref_def: refDef })) : Promise.resolve(null)), [seasonId, month, dep, refDef]);
  const [detail, setDetail] = useState<any>(null); const [review, setReview] = useState<any>(null); const [targets, setTargets] = useState<any>(null);
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />;
  const items = (d.data?.items ?? []).filter((i: any) => i.definition.family === family);
  return (
    <>
      <PageHeader title="Bibliothèque des indicateurs" subtitle={d.data ? `${monthLabel(d.data.month)} — mensuel ${periodLabel(d.data.periods.mensuel)} ; cumul ${periodLabel(d.data.periods.cumul)} (saison ${season?.label})` : ''}
        actions={<>
          {family === 'financier' && <Select className="h-9 w-52" value={dep} onChange={setDep} options={opts(deps)} placeholder="Périmètre : tout le club" />}
          {family === 'formation' && <Select className="h-9 w-64" value={refDef} onChange={setRefDef} options={[{ value: 'debut_periode', label: 'Effectif de référence : début de période' }, { value: 'moyen', label: 'Effectif de référence : moyen mensuel' }]} />}
        </>} />
      <Tabs value={family} onChange={setFamily} tabs={FAMILIES} />
      {d.loading || !d.data ? <Spinner /> : (
        <div className="overflow-x-auto rounded-md border border-stone-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              <tr><th className="px-3 py-2">Indicateur</th><th className="px-3 text-right">Mois</th><th className="px-3 text-right">Cumul saison</th><th className="px-3 text-right">Objectif</th><th className="px-3 text-right">Écart (cumul)</th><th className="px-3">Appréciation</th><th className="px-3">Responsable</th><th className="px-3">Validation</th><th className="px-3" /></tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {items.map((it: any) => {
                const issues = [it.mensuel, it.cumul].filter((r: any) => r.status !== 'ok' || r.reserves?.length);
                return (
                  <tr key={it.definition.code} className="hover:bg-stone-50">
                    <td className="px-3 py-2"><div className="flex items-center gap-1.5"><span className="font-mono text-[11px] text-ink-500">{it.definition.code}</span><button className="text-left font-medium hover:underline" onClick={() => setDetail(it)}>{it.definition.name}</button><KpiInfo item={it} /></div>
                      <div className="text-[11px] text-ink-500">{it.definition.unit} · {it.definition.direction === 'hausse_favorable' ? '↑ favorable' : it.definition.direction === 'baisse_favorable' ? '↓ favorable' : 'neutre'}</div>
                      {issues.length > 0 && <div className="mt-0.5 text-[11px] text-amber-800">{issues.map((r: any) => r.reason ?? r.reserves?.[0]).filter(Boolean)[0]}</div>}</td>
                    <td className={cx('px-3 text-right tabular-nums', it.mensuel.status !== 'ok' && 'text-xs text-amber-700')}>{kpiDisplay(it, 'mensuel')}</td>
                    <td className={cx('px-3 text-right font-semibold tabular-nums', it.cumul.status !== 'ok' && 'text-xs font-normal text-amber-700')}>{kpiDisplay(it, 'cumul')}</td>
                    <td className="px-3 text-right tabular-nums">{it.target ? num(it.target.value) : <span className="text-xs text-ink-400">Non fixé</span>}</td>
                    <td className="px-3 text-right"><VarianceCell v={it.variance} unit={it.definition.unit} /></td>
                    <td className="px-3"><Badge status={it.variance.assessment} /></td>
                    <td className="px-3 text-xs">{it.definition.responsible ?? '—'}</td>
                    <td className="px-3"><Badge status={it.review?.validation_status ?? 'a_valider'} /></td>
                    <td className="whitespace-nowrap px-3 text-right">
                      {can('kpi.review') && <button className="mr-2 text-xs text-brand-700 hover:underline" onClick={() => setReview(it)}>Commenter</button>}
                      <button className="text-xs text-brand-700 hover:underline" onClick={() => setTargets(it)}>Objectifs</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-ink-500">Convention d'écart : réel − objectif, comparé sur le cumul de la saison. Pour les KPI en %, l'écart est exprimé en points. Les objectifs ne sont jamais générés automatiquement : ils sont proposés puis approuvés par un utilisateur habilité.</p>
      {detail && <KpiDetail it={detail} onClose={() => setDetail(null)} />}
      {review && <ReviewModal it={review} month={d.data!.month} onClose={() => setReview(null)} onSaved={d.reload} />}
      {targets && <TargetsModal it={targets} seasonId={seasonId!} onClose={() => setTargets(null)} onChanged={d.reload} />}
    </>
  );
}

const MONEY_RATIOS = new Set(['F2', 'F3', 'F5', 'F6', 'F8']);
function ResultBlock({ title, r, unit, code }: { title: string; r: any; unit: string; code: string }) {
  const part = (x: number) => (MONEY_RATIOS.has(code) ? mad(x) : num(x));
  return (
    <div className="rounded-md border border-stone-200 p-3">
      <div className="text-xs font-medium text-ink-500">{title}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{r.status === 'ok' ? (unit === 'MAD' ? mad(r.value) : `${num(r.display)} ${unit}`) : label(r.status)}</div>
      {r.reason && <div className="text-xs text-amber-800">{r.reason}</div>}
      {r.numerator != null && r.denominator != null && <div className="mt-1 text-[11px] text-ink-500">Numérateur : {part(r.numerator)} · Dénominateur : {part(r.denominator)}</div>}
      {r.reserves?.map((x: string) => <div key={x} className="mt-1 text-[11px] text-amber-800">⚠ {x}</div>)}
    </div>
  );
}

function KpiDetail({ it, onClose }: { it: any; onClose: () => void }) {
  const c = it.cumul.details ?? it.mensuel.details;
  return (
    <Modal open onClose={onClose} title={`${it.definition.code} · ${it.definition.name}`} wide>
      <div className="space-y-4 text-sm">
        <div className="rounded-md bg-stone-50 p-3"><div>{it.definition.definition}</div><div className="mt-1"><b>Formule :</b> {it.definition.formula}</div><div className="mt-1"><b>Source :</b> {it.definition.source} · <b>Fréquence :</b> {it.definition.frequency}</div>{it.definition.interpretation && <div className="mt-1 text-ink-600">{it.definition.interpretation}</div>}</div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><ResultBlock title="Valeur du mois" r={it.mensuel} unit={it.definition.unit} code={it.definition.code} /><ResultBlock title="Cumul de la saison" r={it.cumul} unit={it.definition.unit} code={it.definition.code} /></div>
        {c?.engagees_cents !== undefined && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[['Engagées', c.engagees_cents], ['Comptabilisées', c.comptabilisees_cents], ['Payées', c.payees_cents], ['Budget', c.budget_cents]].map(([k, v]) => <div key={k} className="rounded border border-stone-200 p-2"><div className="text-[11px] text-ink-500">{k}</div><div className="tabular-nums">{mad(v as number)}</div></div>)}</div>}
        {c?.ventilation && <table className="min-w-full text-sm"><thead className="text-[11px] uppercase text-ink-500"><tr><th className="py-1 text-left">Source</th><th className="text-right">Montant</th><th className="text-right">Part</th></tr></thead><tbody>{c.ventilation.map((v: any) => <tr key={v.source} className="border-t border-stone-100"><td className="py-1">{v.source}</td><td className="text-right tabular-nums">{mad(v.cents)}</td><td className="text-right tabular-nums">{num(v.part)} %</td></tr>)}</tbody></table>}
        {c?.anciennete_cents && <><div className="grid grid-cols-4 gap-2">{Object.entries(c.anciennete_cents).map(([k, v]) => <div key={k} className="rounded border border-stone-200 p-2"><div className="text-[11px] text-ink-500">{k} jours</div><div className="tabular-nums">{mad(v as number)}</div></div>)}</div>
          <table className="min-w-full text-sm"><tbody>{c.dettes.map((x: any) => <tr key={x.reference} className="border-t border-stone-100"><td className="py-1">{x.reference}</td><td>{x.third_party}</td><td>{dfr(x.due_date)}</td><td className="text-right tabular-nums">{mad(x.outstanding_cents)}</td></tr>)}</tbody></table></>}
        {c?.a_recouvrer_ouverture_cents !== undefined && <p>{c.creances_concernees} créance(s) échue(s) en début de période pour {mad(c.a_recouvrer_ouverture_cents)} ; {mad(c.recouvre_cents)} recouvrés pendant la période (plafonnés au reste dû).</p>}
        {c?.definition_effectif_reference && <p>Effectif de référence : {c.definition_effectif_reference} = {num(c.effectif_reference)} ; promus : {c.promus}.</p>}
        {c?.comptes && <p className="text-xs text-ink-500">Détail par compte disponible dans le module Trésorerie.</p>}
        {it.definition.id && <LinkedDecisions type="kpi" id={it.definition.id} />}
      </div>
    </Modal>
  );
}

function ReviewModal({ it, month, onClose, onSaved }: { it: any; month: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [v, setV] = useState({ comment: it.review?.comment ?? '', corrective_action: it.review?.corrective_action ?? '', validation_status: it.review?.validation_status ?? 'a_valider' });
  return (
    <Modal open onClose={onClose} title={`Revue ${it.definition.code} — ${monthLabel(month)}`} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" onClick={async () => {
      try { await api.put('/kpi-reviews', { kpi_code: it.definition.code, month, ...v }); toast('Revue enregistrée.'); onSaved(); onClose(); } catch (e) { toast(errorText(e), 'bad'); }
    }}>Enregistrer</Button></>}>
      <div className="space-y-3">
        {it.review?.validated_at && <p className="text-xs text-ink-500">Validé par {it.review.validated_by_name} le {dtfr(it.review.validated_at)}</p>}
        <Field label="Commentaire explicatif"><textarea className={inputCls} rows={3} value={v.comment} onChange={(e) => setV({ ...v, comment: e.target.value })} /></Field>
        <Field label="Action corrective (si nécessaire)"><textarea className={inputCls} rows={2} value={v.corrective_action} onChange={(e) => setV({ ...v, corrective_action: e.target.value })} /></Field>
        <Field label="Statut de validation"><Select value={v.validation_status} onChange={(x) => setV({ ...v, validation_status: x })} options={[{ value: 'a_valider', label: 'À valider' }, { value: 'valide', label: 'Validé' }, { value: 'conteste', label: 'Contesté' }]} /></Field>
      </div>
    </Modal>
  );
}

function TargetsModal({ it, seasonId, onClose, onChanged }: { it: any; seasonId: number; onClose: () => void; onChanged: () => void }) {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const list = useLoad(() => api.get('/kpi-targets' + qs({ kpi_code: it.definition.code })), [it.definition.code]);
  const [v, setV] = useState({ target_value: '', rationale: '' });
  const decide = async (id: number, d: 'approve' | 'reject') => {
    if (!(await confirm({ title: d === 'approve' ? "Approuver l'objectif" : "Rejeter l'objectif", message: d === 'approve' ? "L'objectif approuvé précédemment pour la saison sera remplacé (historique conservé)." : "L'objectif sera rejeté." })).ok) return;
    try { await api.post(`/kpi-targets/${id}/${d}`); toast('Décision enregistrée.'); list.reload(); onChanged(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  return (
    <Modal open onClose={onClose} title={`Objectifs — ${it.definition.code} ${it.definition.name}`} wide>
      {can('kpi.target.propose') && (
        <Card title="Proposer un objectif pour la saison" className="mb-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[160px_1fr_auto] sm:items-end">
            <Field label={`Valeur (${it.definition.unit})`}><input inputMode="decimal" className={inputCls} value={v.target_value} onChange={(e) => setV({ ...v, target_value: e.target.value })} /></Field>
            <Field label="Justification (obligatoire)"><input className={inputCls} value={v.rationale} onChange={(e) => setV({ ...v, rationale: e.target.value })} placeholder="Ex. décision du comité directeur du …" /></Field>
            <Button variant="primary" onClick={async () => {
              const n = Number(v.target_value.replace(/\s/g, '').replace(',', '.'));
              if (!v.target_value || Number.isNaN(n)) return toast('Valeur invalide.', 'bad');
              try { await api.post('/kpi-targets', { kpi_code: it.definition.code, season_id: seasonId, target_value: n, rationale: v.rationale }); toast('Objectif proposé, en attente d\'approbation.'); setV({ target_value: '', rationale: '' }); list.reload(); } catch (e) { toast(errorText(e), 'bad'); }
            }}>Proposer</Button>
          </div>
        </Card>
      )}
      {list.loading ? <Spinner /> : (
        <table className="min-w-full text-sm"><thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-2 py-1.5 text-left">Saison</th><th className="px-2 text-right">Valeur</th><th className="px-2 text-left">Justification</th><th className="px-2 text-left">Proposé</th><th className="px-2 text-left">Décision</th><th className="px-2 text-left">Statut</th><th /></tr></thead>
          <tbody className="divide-y divide-stone-100">{(list.data ?? []).map((t: any) => (
            <tr key={t.id}><td className="px-2 py-1.5">{t.season_label}</td><td className="px-2 text-right tabular-nums">{num(t.target_value)}</td><td className="px-2">{t.rationale}</td><td className="px-2 text-xs">{t.proposed_by_name}<br />{dtfr(t.proposed_at)}</td><td className="px-2 text-xs">{t.approved_by_name ?? '—'}<br />{t.approved_at ? dtfr(t.approved_at) : ''}</td><td className="px-2"><Badge status={t.status} /></td>
              <td className="px-2 text-right">{can('kpi.target.approve') && t.status === 'propose' && <div className="flex gap-1"><Button size="sm" variant="primary" onClick={() => decide(t.id, 'approve')}>Approuver</Button><Button size="sm" variant="danger" onClick={() => decide(t.id, 'reject')}>Rejeter</Button></div>}</td></tr>
          ))}{!list.data?.length && <tr><td colSpan={7} className="px-2 py-4 text-center text-ink-500">Aucun objectif.</td></tr>}</tbody></table>
      )}
    </Modal>
  );
}
