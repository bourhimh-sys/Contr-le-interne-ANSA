import { useState } from 'react';
import { api, errorText } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { DeleteLink } from '../lib/deletion';
import { useRef_, opts } from '../lib/refs';
import { Badge, Button, Card, Field, Modal, PageHeader, Select, Spinner, useConfirm } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { kpiDisplay } from '../components/Kpi';
import { dtfr, monthLabel } from '../lib/format';

export default function Reports() {
  const { seasons, seasonId, month, can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const list = useLoad(() => api.get('/reports'), []);
  const deps = useRef_('/departments');
  const [f, setF] = useState({ season_id: '', month: '', department_id: '', family: '', validation: '' });
  const [busy, setBusy] = useState(false); const [view, setView] = useState<number | null>(null);
  const season = seasons.find((s) => s.id === Number(f.season_id || seasonId));
  const months: string[] = [];
  if (season) { let [y, m] = season.start_date.slice(0, 7).split('-').map(Number); const [ey, em] = season.end_date.slice(0, 7).split('-').map(Number); while (y < ey || (y === ey && m <= em)) { months.push(`${y}-${String(m).padStart(2, '0')}-01`); m++; if (m > 12) { m = 1; y++; } } }
  const generate = async () => {
    setBusy(true);
    try {
      const r = await api.post('/reports', { season_id: Number(f.season_id || seasonId), month: f.month || month, department_id: f.department_id ? Number(f.department_id) : null, family: f.family || null, validation: f.validation || null });
      toast('Rapport généré.'); list.reload(); setView(r.id);
    } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader title="Reporting mensuel" subtitle="Rapport figé à la date de génération, exportable en PDF, Excel et CSV, avec auteur, période et statut de validation." />
      {can('reports.generate') && (
        <Card title="Générer un rapport" className="mb-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-6 md:items-end">
            <Field label="Saison"><Select value={f.season_id || seasonId || ''} onChange={(v) => setF({ ...f, season_id: v, month: '' })} options={seasons.map((s) => ({ value: s.id, label: s.label }))} /></Field>
            <Field label="Mois"><Select value={f.month || (months.includes(month) ? month : months[0])} onChange={(v) => setF({ ...f, month: v })} options={months.map((m) => ({ value: m, label: monthLabel(m) }))} /></Field>
            <Field label="Département"><Select value={f.department_id} onChange={(v) => setF({ ...f, department_id: v })} options={opts(deps)} placeholder="Tout le club" /></Field>
            <Field label="Catégorie de KPI"><Select value={f.family} onChange={(v) => setF({ ...f, family: v })} placeholder="Toutes" options={[{ value: 'financier', label: 'Financiers' }, { value: 'sportif', label: 'Sportifs' }, { value: 'formation', label: 'Formation' }, { value: 'gouvernance', label: 'Gouvernance' }]} /></Field>
            <Field label="Statut de validation des KPI"><Select value={f.validation} onChange={(v) => setF({ ...f, validation: v })} placeholder="Tous" options={[{ value: 'a_valider', label: 'À valider' }, { value: 'valide', label: 'Validés' }, { value: 'conteste', label: 'Contestés' }]} /></Field>
            <Button variant="primary" onClick={generate} disabled={busy}>{busy ? 'Génération…' : 'Générer'}</Button>
          </div>
        </Card>
      )}
      {list.loading && !list.data ? <Spinner /> : (
        <DataTable deletable={{ entity: 'reports', onDone: list.reload }} rows={list.data ?? []} onRowClick={(r) => setView(r.id)} columns={[
          { key: 'month', label: 'Période', render: (r) => monthLabel(r.month) }, { key: 'season_label', label: 'Saison' }, { key: 'department_name', label: 'Département', render: (r) => r.department_name ?? 'Tout le club' },
          { key: 'generated_at', label: 'Généré le', render: (r) => dtfr(r.generated_at) }, { key: 'generated_by_name', label: 'Auteur' },
          { key: 'status', label: 'Statut', render: (r) => <Badge status={r.status}>{r.status === 'valide' ? `Validé — ${r.validated_by_name}` : 'Brouillon'}</Badge> },
          { key: 'exp', label: 'Exports', render: (r) => <span className="flex gap-2 text-xs" onClick={(e) => e.stopPropagation()}>{['pdf', 'xlsx', 'csv'].map((x) => <a key={x} className="font-medium text-brand-700 hover:underline" href={`/api/reports/${r.id}/export/${x}`}>{x.toUpperCase()}</a>)}</span> },
          { key: 'v', label: '', render: (r) => can('reports.validate') && r.status !== 'valide' && <Button size="sm" onClick={async (e) => { e.stopPropagation(); if ((await confirm({ title: 'Valider le rapport', message: 'Le rapport sera marqué comme validé pour présentation au comité directeur. Les données du rapport sont figées.' })).ok) { try { await api.post(`/reports/${r.id}/validate`); toast('Rapport validé.'); list.reload(); } catch (x) { toast(errorText(x), 'bad'); } } }}>Valider</Button> },
        ]} />
      )}
      {view && <ReportView id={view} onClose={() => setView(null)} onDeleted={() => { setView(null); list.reload(); }} />}
    </>
  );
}

function ReportView({ id, onClose, onDeleted }: { id: number; onClose: () => void; onDeleted: () => void }) {
  const d = useLoad(() => api.get(`/reports/${id}`), [id]);
  const s = d.data?.snapshot;
  return (
    <Modal open onClose={onClose} title={s ? `Rapport — ${monthLabel(s.month)} · ${s.club.name}` : 'Rapport'} wide
      footer={<><span className="mr-auto"><DeleteLink entity="reports" id={id} label="Supprimer le rapport" className="text-sm text-red-700 hover:underline" onDone={onDeleted} /></span>{['pdf', 'xlsx', 'csv'].map((x) => <a key={x} href={`/api/reports/${id}/export/${x}`}><Button variant={x === 'pdf' ? 'primary' : 'secondary'}>Exporter {x.toUpperCase()}</Button></a>)}</>}>
      {d.loading || !s ? <Spinner /> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap gap-2 text-xs text-ink-500"><span>Généré le {dtfr(d.data.generated_at)} par {d.data.generated_by_name}</span><Badge status={d.data.status} />{s.club.is_demo && <Badge tone="warn">Données fictives</Badge>}</div>
          <section><h4 className="mb-1 font-semibold">Synthèse exécutive</h4><ul className="ml-4 list-disc space-y-1">{s.summary.map((x: string) => <li key={x}>{x}</li>)}</ul></section>
          <section><h4 className="mb-1 font-semibold">Indicateurs</h4>
            <table className="min-w-full text-xs"><tbody>{s.kpis.map((it: any) => <tr key={it.definition.code} className="border-t border-stone-100"><td className="py-1 font-mono">{it.definition.code}</td><td>{it.definition.name}</td><td className="text-right tabular-nums">{kpiDisplay(it, 'mensuel')}</td><td className="text-right font-medium tabular-nums">{kpiDisplay(it, 'cumul')}</td><td className="pl-2"><Badge status={it.variance.assessment} /></td></tr>)}</tbody></table></section>
          <section><h4 className="mb-1 font-semibold">Données manquantes et réserves de fiabilité ({s.reserves.length})</h4><ul className="ml-4 max-h-48 list-disc overflow-y-auto text-xs text-ink-600">{s.reserves.map((x: string) => <li key={x}>{x}</li>)}</ul></section>
        </div>
      )}
    </Modal>
  );
}
