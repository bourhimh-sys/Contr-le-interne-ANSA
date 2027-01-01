import { useState } from 'react';
import { api, qs } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { Button, Field, Modal, PageHeader, Select, Spinner, inputCls } from '../components/ui';
import { dtfr } from '../lib/format';

export default function Audit() {
  const [f, setF] = useState({ entity: '', action: '', search: '' }); const [page, setPage] = useState(1);
  const d = useLoad(() => api.get('/audit' + qs({ ...f, page })), [f, page]);
  const [view, setView] = useState<any>(null);
  const pages = d.data ? Math.max(1, Math.ceil(d.data.total / d.data.size)) : 1;
  return (
    <>
      <PageHeader title="Journal d'audit" subtitle="Créations, modifications, validations, suppressions, connexions et exports. Le journal n'est pas modifiable depuis l'application." />
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Field label="Recherche"><input className={inputCls} value={f.search} onChange={(e) => { setF({ ...f, search: e.target.value }); setPage(1); }} placeholder="Utilisateur, identifiant, motif" /></Field>
        <Field label="Objet"><Select value={f.entity} onChange={(v) => { setF({ ...f, entity: v }); setPage(1); }} placeholder="Tous" options={['revenues', 'revenue_receipts', 'expenses', 'expense_payments', 'budget_versions', 'budgets', 'bank_movements', 'contracts', 'kpi_targets', 'kpi_reviews', 'alerts', 'actions', 'reports', 'import_batches', 'periods', 'users', 'clubs', 'categories'].map((x) => ({ value: x, label: x }))} /></Field>
        <Field label="Action"><Select value={f.action} onChange={(v) => { setF({ ...f, action: v }); setPage(1); }} placeholder="Toutes" options={['create', 'update', 'update_validated', 'delete', 'validate', 'approve', 'reject', 'submit', 'revise', 'cancel', 'close', 'import', 'export', 'login', 'reconcile', 'unreconcile', 'restore', 'purge'].map((x) => ({ value: x, label: x }))} /></Field>
      </div>
      {d.loading || !d.data ? <Spinner /> : (
        <div className="overflow-x-auto rounded-md border border-stone-200 bg-white">
          <table className="min-w-full text-sm"><thead className="bg-stone-50 text-left text-[11px] uppercase text-ink-500"><tr><th className="px-3 py-2">Date</th><th className="px-3">Utilisateur</th><th className="px-3">Action</th><th className="px-3">Objet</th><th className="px-3">Id</th><th className="px-3">Motif</th><th /></tr></thead>
            <tbody className="divide-y divide-stone-100">{d.data.rows.map((r: any) => (
              <tr key={r.id}><td className="whitespace-nowrap px-3 py-1.5">{dtfr(r.at)}</td><td className="px-3">{r.user_label ?? '—'}</td><td className="px-3"><code className="text-xs">{r.action}</code></td><td className="px-3"><code className="text-xs">{r.entity}</code></td><td className="px-3 text-xs">{r.entity_id}</td><td className="px-3 text-xs">{r.reason}</td>
                <td className="px-3 text-right">{(r.before || r.after) && <button className="text-xs text-brand-700 hover:underline" onClick={() => setView(r)}>Détail</button>}</td></tr>
            ))}</tbody></table>
        </div>
      )}
      <div className="mt-2 flex items-center justify-between text-xs text-ink-500"><span>{d.data?.total ?? 0} entrée(s)</span><span className="flex items-center gap-2"><Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</Button>Page {page} / {pages}<Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</Button></span></div>
      <Modal open={!!view} onClose={() => setView(null)} title={`${view?.action} · ${view?.entity} ${view?.entity_id ?? ''}`} wide>
        {view && <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div><div className="mb-1 text-xs font-semibold">Avant</div><pre className="max-h-96 overflow-auto rounded bg-stone-50 p-2 text-[11px]">{JSON.stringify(view.before, null, 2)}</pre></div>
          <div><div className="mb-1 text-xs font-semibold">Après</div><pre className="max-h-96 overflow-auto rounded bg-stone-50 p-2 text-[11px]">{JSON.stringify(view.after, null, 2)}</pre></div>
        </div>}
      </Modal>
    </>
  );
}
