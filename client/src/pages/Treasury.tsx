import { useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine } from 'recharts';
import { api, errorText, qs } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { useRef_, opts, invalidateRefs } from '../lib/refs';
import { Badge, Button, Card, Empty, ErrorBox, Field, PageHeader, Select, Spinner, Stat, Tabs, inputCls, useConfirm, cx } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { FormModal } from '../components/FormModal';
import { dfr, mad, num, todayISO } from '../lib/format';

export default function Treasury() {
  const [tab, setTab] = useState('situation');
  return (
    <>
      <PageHeader title="Trésorerie" subtitle="Soldes, montants indisponibles, rapprochement bancaire et prévisionnel" />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'situation', label: 'Situation' }, { value: 'mouvements', label: 'Mouvements bancaires' }, { value: 'rapprochement', label: 'Rapprochement' }, { value: 'previsionnel', label: 'Prévisionnel' }, { value: 'comptes', label: 'Comptes' }]} />
      {tab === 'situation' && <Situation />}{tab === 'mouvements' && <Movements />}{tab === 'rapprochement' && <Reconciliation />}{tab === 'previsionnel' && <Forecast />}{tab === 'comptes' && <Accounts />}
    </>
  );
}

function Situation() {
  const [asOf, setAsOf] = useState(todayISO());
  const d = useLoad(() => api.get('/treasury' + qs({ as_of: asOf })), [asOf]);
  if (d.error) return <ErrorBox error={d.error} />;
  if (d.loading || !d.data) return <Spinner />;
  const f1 = d.data.f1;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Situation au"><input type="date" className={inputCls} value={asOf} onChange={(e) => setAsOf(e.target.value)} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Trésorerie disponible (F1)" value={f1.status === 'ok' ? <span className={f1.value < 0 ? 'text-red-700' : ''}>{mad(f1.value)}</span> : f1.reason} />
        <Stat label="Soldes bancaires (comptables)" value={mad(f1.details?.soldes_bancaires_cents)} /><Stat label="Caisse" value={mad(f1.details?.caisse_cents)} /><Stat label="Montants indisponibles" value={mad(f1.details?.indisponible_cents)} />
      </div>
      {!!f1.reserves?.length && <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><b>Réserves de fiabilité :</b><ul className="ml-4 mt-1 list-disc">{f1.reserves.map((r: string) => <li key={r}>{r}</li>)}</ul></div>}
      <Card title="Détail par compte" pad={false}>
        <div className="overflow-x-auto"><table className="min-w-full text-sm">
          <thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-2 text-left">Compte</th><th className="px-3 text-right">Solde d'ouverture</th><th className="px-3 text-right">Encaissements</th><th className="px-3 text-right">Décaissements</th><th className="px-3 text-right">Solde comptable</th><th className="px-3 text-right">Solde relevé</th><th className="px-3 text-right">Écart</th><th className="px-3 text-right">Indisponible</th><th className="px-3 text-right">Disponible</th><th className="px-3 text-right">Non rapprochés</th></tr></thead>
          <tbody className="divide-y divide-stone-100">{d.data.accounts.map((a: any) => (
            <tr key={a.id}><td className="px-3 py-2">{a.name} <Badge tone="neutral">{a.type}</Badge></td><td className="px-3 text-right tabular-nums">{mad(a.opening_balance_cents)}</td><td className="px-3 text-right tabular-nums">{mad(a.receipts)}</td><td className="px-3 text-right tabular-nums">{mad(a.payments)}</td>
              <td className="px-3 text-right font-medium tabular-nums">{mad(a.book_balance)}</td><td className="px-3 text-right tabular-nums">{a.type === 'caisse' ? '—' : a.statement_balance == null ? <span className="text-amber-700">Aucun relevé</span> : mad(a.statement_balance)}</td>
              <td className={cx('px-3 text-right tabular-nums', a.reconciliation_gap ? 'text-amber-700' : '')}>{a.reconciliation_gap == null ? '—' : mad(a.reconciliation_gap)}</td><td className="px-3 text-right tabular-nums">{mad(a.restricted)}</td>
              <td className="px-3 text-right font-semibold tabular-nums">{mad(a.available)}</td><td className="px-3 text-right tabular-nums">{a.type === 'banque' ? `${a.unreconciled_movements} mvt · ${a.unreconciled_ops} op.` : '—'}</td></tr>
          ))}</tbody>
        </table></div>
      </Card>
      <p className="text-xs text-ink-500">Solde comptable = ouverture + encaissements − décaissements enregistrés. Solde relevé = ouverture + mouvements bancaires importés. Trésorerie disponible = soldes comptables − montants indisponibles ; les écarts et mouvements non rapprochés sont signalés en réserve.</p>
    </div>
  );
}

function Movements() {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const accounts = useRef_('/accounts');
  const [acc, setAcc] = useState(''); const [onlyOpen, setOnlyOpen] = useState(false);
  const list = useLoad(() => api.get('/movements' + qs({ account_id: acc, unreconciled: onlyOpen ? 1 : '' })), [acc, onlyOpen]);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <DataTable deletable={{ entity: 'bank_movements', onDone: list.reload }} rows={list.data ?? []} initialSort={{ key: 'mv_date', dir: -1 }}
        toolbar={<>
          <Field label="Compte"><Select value={acc} onChange={setAcc} options={opts(accounts, 'name', (a) => a.type === 'banque')} placeholder="Tous" /></Field>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Non rapprochés uniquement</label>
          {can('treasury.write') && <Button className="mb-0.5" onClick={() => setAdding(true)}>Saisir un mouvement</Button>}
          <span className="pb-2 text-xs text-ink-500">L'import de relevés se fait dans le module Importation.</span>
        </>}
        columns={[
          { key: 'mv_date', label: 'Date', render: (r) => dfr(r.mv_date) }, { key: 'account_name', label: 'Compte' }, { key: 'label', label: 'Libellé' },
          { key: 'amount_cents', label: 'Montant', align: 'right', render: (r) => <span className={r.amount_cents < 0 ? 'text-red-700' : 'text-emerald-700'}>{mad(r.amount_cents)}</span> },
          { key: 'data_origin', label: 'Origine', hideOnMobile: true },
          { key: 'reconciled', label: 'Rapprochement', render: (r) => (r.receipt_ref || r.payment_ref ? <Badge tone="good">{r.receipt_ref ?? r.payment_ref}</Badge> : <Badge tone="warn">Non rapproché</Badge>), searchValue: (r) => r.receipt_ref ?? r.payment_ref ?? 'non rapproché' },
        ]} />
      <FormModal open={adding} onClose={() => setAdding(false)} title="Mouvement bancaire" fields={[
        { name: 'account_id', label: 'Compte', type: 'select', required: true, options: opts(accounts, 'name', (a) => a.type === 'banque') },
        { name: 'mv_date', label: 'Date de valeur', type: 'date', required: true, half: true }, { name: 'amount_cents', label: 'Montant (négatif = sortie)', type: 'moneySigned', required: true, half: true },
        { name: 'label', label: 'Libellé du relevé', required: true }, { name: 'external_ref', label: 'Référence externe' }]} initial={{ mv_date: todayISO() }}
        onSubmit={async (p) => { if (!p.amount_cents) throw new Error('Montant non nul requis.'); await api.post('/movements', p); toast('Mouvement enregistré.'); list.reload(); }} />
    </>
  );
}

function Reconciliation() {
  const { can } = useApp(); const toast = useToast();
  const accounts = useRef_('/accounts');
  const [acc, setAcc] = useState('');
  const accId = acc || accounts.find((a) => a.type === 'banque')?.id;
  const d = useLoad(() => (accId ? api.get('/reconciliation' + qs({ account_id: accId })) : Promise.resolve(null)), [accId]);
  const [sel, setSel] = useState<Record<number, string>>({});
  const reconcile = async (mvId: number, kind: 'receipt' | 'payment', id: number) => {
    try { await api.post(`/movements/${mvId}/reconcile`, kind === 'receipt' ? { receipt_id: id } : { payment_id: id }); toast('Mouvement rapproché.'); d.reload(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  if (!accounts.length) return <Spinner />;
  return (
    <div className="space-y-4">
      <Field label="Compte bancaire" className="max-w-xs"><Select value={accId ?? ''} onChange={setAcc} options={opts(accounts, 'name', (a) => a.type === 'banque')} /></Field>
      {d.loading ? <Spinner /> : d.error ? <ErrorBox error={d.error} /> : d.data && (
        <>
          <div className="grid grid-cols-3 gap-2"><Stat label="Mouvements non rapprochés" value={d.data.movements.length} /><Stat label="Encaissements sans relevé" value={d.data.receipts.length} /><Stat label="Paiements sans relevé" value={d.data.payments.length} /></div>
          <Card title="Mouvements du relevé à rapprocher" pad={false}>
            {!d.data.movements.length ? <div className="p-4"><Empty>Tous les mouvements sont rapprochés.</Empty></div> : (
              <div className="overflow-x-auto"><table className="min-w-full text-sm">
                <thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-2 text-left">Date</th><th className="px-3 text-left">Libellé</th><th className="px-3 text-right">Montant</th><th className="px-3 text-left">Opération correspondante</th><th /></tr></thead>
                <tbody className="divide-y divide-stone-100">{d.data.movements.map((m: any) => {
                  const sug = d.data.suggestions.find((s: any) => s.movement_id === m.id);
                  const pool = m.amount_cents > 0 ? d.data.receipts.filter((r: any) => r.amount_cents === m.amount_cents) : [...d.data.payments.filter((p: any) => p.amount_cents === -m.amount_cents), ...d.data.receipts.filter((r: any) => r.amount_cents === m.amount_cents)];   // un remboursement du Store est un encaissement négatif
                  const keyOf = (x: any) => `${d.data.receipts.includes(x) ? 'receipt' : 'payment'}:${x.id}`;
                  const suggested = sug ? `${sug.kind ?? (m.amount_cents > 0 ? 'receipt' : 'payment')}:${sug.target_id}` : ''; const chosen = sel[m.id] ?? suggested;
                  return (
                    <tr key={m.id}><td className="px-3 py-2">{dfr(m.mv_date)}</td><td className="px-3">{m.label}</td><td className={cx('px-3 text-right tabular-nums', m.amount_cents < 0 ? 'text-red-700' : 'text-emerald-700')}>{mad(m.amount_cents)}</td>
                      <td className="px-3">{pool.length ? <Select className="h-8 py-1 text-xs" value={chosen} onChange={(v) => setSel({ ...sel, [m.id]: v })} placeholder="— Choisir —" options={pool.map((x: any) => ({ value: keyOf(x), label: `${x.reference} · ${dfr(x.d)} · ${x.tiers ?? ''}` }))} />
                        : <span className="text-xs text-ink-500">Aucune opération de même montant : enregistrez l'opération (ex. frais bancaires) puis rapprochez.</span>}</td>
                      <td className="px-3 text-right">{can('treasury.write') && chosen && <Button size="sm" onClick={() => { const [kind, id] = chosen.split(':'); reconcile(m.id, kind as 'receipt' | 'payment', Number(id)); }}>Rapprocher{suggested && suggested === chosen ? ' (suggéré)' : ''}</Button>}</td></tr>
                  );
                })}</tbody>
              </table></div>
            )}
          </Card>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card title="Encaissements non retrouvés sur relevé" pad={false}><SimpleList rows={d.data.receipts} /></Card>
            <Card title="Paiements non retrouvés sur relevé" pad={false}><SimpleList rows={d.data.payments} negative /></Card>
          </div>
        </>
      )}
    </div>
  );
}
function SimpleList({ rows, negative }: { rows: any[]; negative?: boolean }) {
  if (!rows.length) return <div className="p-4 text-sm text-ink-500">Aucun.</div>;
  return <ul className="divide-y divide-stone-100 text-sm">{rows.map((r) => <li key={r.id} className="flex justify-between gap-2 px-3 py-1.5"><span>{dfr(r.d)} · {r.reference} · <span className="text-ink-500">{r.tiers ?? ''}</span></span><span className="tabular-nums">{mad(negative ? -r.amount_cents : r.amount_cents)}</span></li>)}</ul>;
}

function Forecast() {
  const [g, setG] = useState<'semaine' | 'mois'>('semaine'); const [h, setH] = useState(8);
  const d = useLoad(() => api.get('/treasury/forecast' + qs({ granularity: g, horizon: h })), [g, h]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Granularité"><Select value={g} onChange={(v) => { setG(v as any); setH(v === 'mois' ? 6 : 8); }} options={[{ value: 'semaine', label: 'Hebdomadaire' }, { value: 'mois', label: 'Mensuelle' }]} /></Field>
        <Field label="Horizon"><Select value={h} onChange={(v) => setH(Number(v))} options={(g === 'semaine' ? [4, 8, 12, 16] : [3, 6, 9, 12]).map((x) => ({ value: x, label: `${x} ${g === 'semaine' ? 'semaines' : 'mois'}` }))} /></Field>
      </div>
      {d.loading ? <Spinner /> : d.error ? <ErrorBox error={d.error} /> : d.data && (
        <>
          <Card title={`Projection à partir de la trésorerie disponible actuelle : ${d.data.depart.status === 'ok' ? mad(d.data.depart.value) : d.data.depart.reason}`}>
            <ResponsiveContainer width="100%" height={260}>
              <ComposedChart data={d.data.rows.map((r: any) => ({ label: r.label, entrees: r.in / 100, sorties: -r.out / 100, solde: r.solde_projete == null ? null : r.solde_projete / 100 }))}>
                <CartesianGrid stroke="#ece9e4" vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} width={60} tickFormatter={(v) => num(v / 1000, 0) + ' k'} />
                <Tooltip formatter={(v: any) => `${num(v, 0)} MAD`} /><Legend wrapperStyle={{ fontSize: 12 }} /><ReferenceLine y={0} stroke="#b4553a" />
                <Bar isAnimationActive={false} dataKey="entrees" name="Entrées attendues" fill="#2f7a55" /><Bar isAnimationActive={false} dataKey="sorties" name="Sorties attendues" fill="#b4553a" />
                <Line isAnimationActive={false} dataKey="solde" name="Solde projeté" stroke="#143d2a" strokeWidth={2} />
              </ComposedChart>
            </ResponsiveContainer>
          </Card>
          <Card title="Détail" pad={false}><div className="overflow-x-auto"><table className="min-w-full text-sm">
            <thead className="bg-stone-50 text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-2 text-left">Période</th><th className="px-3 text-left">Du – au</th><th className="px-3 text-right">Créances dues attendues</th><th className="px-3 text-right">Dettes à payer</th><th className="px-3 text-right">Solde projeté</th><th className="px-3 text-right">Recettes seulement prévues</th><th className="px-3 text-right">Engagements non facturés</th></tr></thead>
            <tbody className="divide-y divide-stone-100">{d.data.rows.map((r: any) => (
              <tr key={r.label}><td className="px-3 py-1.5 font-medium">{r.label}</td><td className="px-3 text-xs text-ink-500">{dfr(r.start)} – {dfr(r.end)}</td><td className="px-3 text-right tabular-nums">{mad(r.in)}</td><td className="px-3 text-right tabular-nums">{mad(r.out)}</td>
                <td className={cx('px-3 text-right font-semibold tabular-nums', r.solde_projete < 0 && 'text-red-700')}>{mad(r.solde_projete)}</td><td className="px-3 text-right tabular-nums text-ink-500">{mad(r.planned_in)}</td><td className="px-3 text-right tabular-nums text-ink-500">{mad(r.committed_out)}</td></tr>
            ))}</tbody></table></div></Card>
          <div className="rounded-md border border-stone-200 bg-white p-3 text-xs text-ink-600">
            <b>Hypothèses :</b> le solde projeté intègre uniquement les créances dues et les factures à payer, à leur date d'échéance. Créances échues reportées en 1re période : {mad(d.data.hypotheses.creances_echues_reportees_en_premiere_periode_cents)} ; dettes échues reportées : {mad(d.data.hypotheses.dettes_echues_reportees_en_premiere_periode_cents)}.
            Non projetés faute d'échéance : créances {mad(d.data.hypotheses.creances_sans_echeance_non_projetees_cents)}, dettes {mad(d.data.hypotheses.dettes_sans_echeance_non_projetees_cents)}. Les recettes seulement prévues et les engagements non facturés sont indiqués à titre d'information et ne modifient pas le solde projeté.
          </div>
        </>
      )}
    </div>
  );
}

function Accounts() {
  const { can } = useApp(); const toast = useToast(); const confirm = useConfirm();
  const list = useLoad(() => api.get('/accounts'), []);
  const [edit, setEdit] = useState<any>(null); const [restr, setRestr] = useState<any>(null);
  const rl = useLoad(() => (restr ? api.get(`/accounts/${restr.id}/restrictions`) : Promise.resolve([])), [restr?.id]);
  const fields = [
    { name: 'name', label: 'Intitulé', required: true }, { name: 'type', label: 'Type', type: 'select' as const, required: true, half: true, options: [{ value: 'banque', label: 'Banque' }, { value: 'caisse', label: 'Caisse' }] },
    { name: 'bank_name', label: 'Banque', half: true }, { name: 'opening_date', label: "Date du solde d'ouverture", type: 'date' as const, required: true, half: true },
    { name: 'opening_balance_cents', label: "Solde d'ouverture", type: 'moneySigned' as const, required: true, half: true }, { name: 'active', label: 'Actif', type: 'checkbox' as const },
  ];
  return (
    <>
      {can('treasury.write') && <Button variant="primary" className="mb-3" onClick={() => setEdit({ active: true, type: 'banque', opening_date: todayISO() })}>Nouveau compte</Button>}
      <DataTable deletable={{ entity: 'bank_accounts', onDone: () => { list.reload(); invalidateRefs('/accounts'); } }} rows={list.data ?? []} searchable={false} onRowClick={(r) => setRestr(r)} columns={[
        { key: 'name', label: 'Compte' }, { key: 'type', label: 'Type' }, { key: 'bank_name', label: 'Banque' }, { key: 'opening_date', label: 'Ouverture', render: (r) => dfr(r.opening_date) },
        { key: 'opening_balance_cents', label: "Solde d'ouverture", align: 'right', render: (r) => mad(r.opening_balance_cents) }, { key: 'active', label: 'Statut', render: (r) => <Badge tone={r.active ? 'good' : 'neutral'}>{r.active ? 'Actif' : 'Inactif'}</Badge> },
        { key: 'e', label: '', render: (r) => can('treasury.write') && <button className="text-xs text-brand-700 hover:underline" onClick={(e) => { e.stopPropagation(); setEdit(r); }}>Modifier</button> },
      ]} />
      {restr && <Card className="mt-4" title={`Montants indisponibles — ${restr.name}`} actions={<>{can('treasury.write') && <Button size="sm" onClick={() => setEdit({ __restr: true, start_date: todayISO() })}>Ajouter</Button>}<Button size="sm" variant="ghost" onClick={() => setRestr(null)}>Fermer</Button></>}>
        {(rl.data ?? []).length ? <ul className="divide-y divide-stone-100 text-sm">{rl.data!.map((x: any) => <li key={x.id} className="flex items-center justify-between py-1.5"><span>{x.reason} · du {dfr(x.start_date)} {x.end_date ? `au ${dfr(x.end_date)}` : '(sans fin)'}</span><span className="flex items-center gap-3 tabular-nums">{mad(x.amount_cents)}{can('treasury.write') && <button className="text-xs text-red-700" onClick={async () => { if ((await confirm({ title: 'Supprimer', message: x.reason, danger: true })).ok) { await api.del(`/restrictions/${x.id}`); rl.reload(); } }}>Supprimer</button>}</span></li>)}</ul> : <Empty>Aucun montant indisponible.</Empty>}
      </Card>}
      <FormModal open={!!edit && !edit.__restr} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier le compte' : 'Nouveau compte'} fields={fields} initial={edit}
        onSubmit={async (p) => { if (edit.id) await api.put(`/accounts/${edit.id}`, p); else await api.post('/accounts', p); toast('Compte enregistré.'); invalidateRefs('/accounts'); list.reload(); }} />
      <FormModal open={!!edit?.__restr} onClose={() => setEdit(null)} title="Montant indisponible" fields={[{ name: 'amount_cents', label: 'Montant', type: 'money', required: true, half: true }, { name: 'reason', label: 'Motif (caution, fonds affectés…)', required: true },
        { name: 'start_date', label: 'Du', type: 'date', required: true, half: true }, { name: 'end_date', label: 'Au (facultatif)', type: 'date', half: true }]} initial={edit}
        onSubmit={async (p) => { await api.post(`/accounts/${restr.id}/restrictions`, p); toast('Enregistré.'); rl.reload(); }} />
    </>
  );
}
