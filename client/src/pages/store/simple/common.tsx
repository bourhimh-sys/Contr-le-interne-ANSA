// Éléments partagés par les rubriques quotidiennes du Store.
import { ReactNode, useState } from 'react';
import { api } from '../../../lib/api';
import { useApp, useLoad } from '../../../lib/hooks';
import { Button, Select, useConfirm } from '../../../components/ui';
import { mad } from '../../../lib/format';
import { Muted, int, plural, useAct, useStore } from '../shared';

export const useStock = () => useLoad<any[]>(() => api.get('/store/simple/stock'), []);
// ------------------------------------------------------------ Période : année entière ou mois
const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
export interface Period { year: string; month: string }
export function usePeriod(all = false) { const { meta } = useStore(); return useState<Period>(all ? { year: '', month: '' } : { year: meta.today.slice(0, 4), month: meta.today.slice(5, 7) }); }
export function rangeOf(p: Period) { if (!p.year) return {}; if (!p.month) return { from: `${p.year}-01-01`, to: `${p.year}-12-31` }; const last = new Date(Date.UTC(Number(p.year), Number(p.month), 0)).getUTCDate(); return { from: `${p.year}-${p.month}-01`, to: `${p.year}-${p.month}-${last}` }; }
export function PeriodPicker({ value, onChange, all }: { value: Period; onChange: (p: Period) => void; all?: boolean }) {
  const { meta } = useStore(); const now = Number(meta.today.slice(0, 4)); const years = Array.from({ length: 8 }, (_, i) => String(now - i));
  return <div className="flex gap-2">{value.year && <Select className="!w-40" aria-label="Mois" value={value.month} onChange={(month) => onChange({ ...value, month })} placeholder="Toute l’année" options={MONTHS.map((label, i) => ({ value: String(i + 1).padStart(2, '0'), label }))} />}<Select className={all ? '!w-48' : '!w-24'} aria-label="Année" value={value.year} onChange={(year) => onChange({ year, month: year ? value.month : '' })} placeholder={all ? 'Toutes les dates' : undefined} options={years.map((y) => ({ value: y, label: y }))} /></div>;
}
// ------------------------------------------------------------ Historique et états vides
/** Historique lisible des modifications d'une opération. */
export function Changes({ journal }: { journal: any[] }) {
  const list = (journal ?? []).filter((j) => !['create', 'validation', 'vente', 'dotation'].includes(j.action)); if (!list.length) return null; const v = (x: any, m: boolean) => (x == null || x === '' ? 'vide' : m ? mad(x) : String(x));
  return <div><h4 className="mb-1.5 text-sm font-semibold">Modifications</h4><ul className="space-y-2 border-l-2 border-stone-200 pl-3 text-sm">{list.map((j) => <li key={j.id}><b className="font-medium">{j.action_label}</b> <Muted>{new Date(j.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, {j.user_label}</Muted>{j.reason && <span className="block">« {j.reason} »</span>}{['update', 'correction'].includes(j.action) && j.details.map((d: any) => <span key={d.key} className="block text-xs text-ink-600">{d.key} : {v(d.before, d.money)} → {v(d.after, d.money)}</span>)}</li>)}</ul></div>;
}
/** Effacement définitif : un élément, ou tous ceux déjà supprimés. Réservé à l'administrateur. */
export function usePurge(kind: 'supplies' | 'bons', after: () => void) {
  const { can } = useApp(); const ask = useConfirm(); const { act } = useAct(); const what = kind === 'bons' ? 'bons de commande annulés' : 'approvisionnements supprimés'; if (!can('settings.manage')) return null;
  return async (o?: { id: number; number: string }) => { const a = await ask({ title: o ? `Effacer définitivement ${o.number} ?` : `Effacer définitivement tous les ${what} ?`, danger: true, confirmLabel: 'Effacer définitivement', message: 'Cette action est irréversible. L’opération disparaît des listes, des dépenses et du registre de stock. Le stock actuel et les comptes ne changent pas. Seul le journal d’audit garde une trace de l’effacement.' }); if (!a.ok) return false;
    const r: any = await act(() => api.post('/store/simple/purge', { kind, ...(o ? { ids: [o.id] } : {}) }), (x: any) => `${plural(x.done.length, 'opération effacée', 'opérations effacées')}${x.kept.length ? `, ${x.kept.length} conservée(s) : ${x.kept[0].reason}` : ''}`); if (r) after(); return !!r; };
}
export const Empty2 = ({ title, children, action }: { title: string; children?: ReactNode; action?: { label: string; run: () => void } }) => <div className="rounded-lg border border-dashed border-stone-300 bg-white px-6 py-10 text-center"><p className="font-medium">{title}</p>{children && <p className="mt-1 text-sm text-ink-600">{children}</p>}{action && <Button variant="primary" className="mt-4" onClick={action.run}>{action.label}</Button>}</div>;
export const More = ({ shown, total, onClick }: { shown: number; total: number; onClick: () => void }) => (shown < total ? <div className="mt-3 text-center"><Button onClick={onClick}>Afficher la suite ({int(total - shown)})</Button></div> : null);
