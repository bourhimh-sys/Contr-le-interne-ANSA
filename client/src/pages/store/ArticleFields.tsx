// Saisie d'un article : tailles proposées selon la catégorie, création immédiate d'une taille, ligne produit / taille / couleur / modèle / espace.
import { useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { useApp, useLoad } from '../../lib/hooks';
import { Button, Select, cx, inputCls } from '../../components/ui';
import { ProductForm } from './Catalogue';
import { Muted, StoreMeta, VariantPicker, destOptions, int, useAct, useStore } from './shared';

/** Tailles d'une catégorie : celles de la sous-catégorie, sinon de la catégorie, sinon toutes. Une taille déjà choisie reste visible. */
export function sizesFor(meta: StoreMeta, category?: number | string | null, sub?: number | string | null, keep: (number | null | undefined)[] = []) {
  const active = meta.sizes.filter((s) => s.active || keep.includes(s.id)); for (const k of [sub, category]) { const own = k ? active.filter((s) => s.category_ids.includes(Number(k)) || keep.includes(s.id)) : []; if (own.some((s) => s.category_ids.includes(Number(k)))) return own; } return active;
}
/** Tailles de la catégorie d'abord, puis toutes les autres : aucune n'est interdite. */
export function sizeOptions(meta: StoreMeta, category?: number | string | null, sub?: number | string | null, keep: (number | null | undefined)[] = []) { const own = sizesFor(meta, category, sub, keep); return [...own, ...meta.sizes.filter((s) => s.active && !own.includes(s))].map((s) => ({ value: s.id, label: s.label })); }
/** Ajout d'une taille sans quitter la saisie. */
export function NewSize({ onAdd, label = 'Nouvelle taille', category }: { onAdd: (id: number) => void; label?: string; category?: number | string | null }) {
  const { can } = useApp(); const { reload } = useStore(); const { act, busy } = useAct(); const [open, setOpen] = useState(false); const [v, setV] = useState(''); if (!can('store.manage')) return null;
  const save = () => v.trim() && act(() => api.post('/store/sizes', { label: v.trim(), category_id: category ? Number(category) : null }), `Taille ${v.trim()} ajoutée`).then((r: any) => { if (r) { reload(); onAdd(r.id); setOpen(false); setV(''); } });
  return !open ? <button type="button" className="whitespace-nowrap text-xs text-brand-700 underline" onClick={() => setOpen(true)}>{label}</button>
    : <span className="inline-flex items-center gap-1"><input autoFocus aria-label="Nom de la nouvelle taille" placeholder="4XL" maxLength={30} className={cx(inputCls, '!w-20 !py-1')} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }} /><button type="button" disabled={busy || !v.trim()} className="text-xs text-brand-700 underline disabled:opacity-40" onClick={save}>Ajouter</button></span>;
}
export interface ArtLine { key: string; product_id: number | null; size_id: string; color: string; model: string; space: string }
export const uid = () => Math.random().toString(36).slice(2); export const blankArt = (): ArtLine => ({ key: uid(), product_id: null, size_id: '', color: '', model: '', space: '' });
export const artBody = (l: ArtLine) => ({ product_id: l.product_id!, size_id: l.size_id ? Number(l.size_id) : null, color: l.color.trim() || null, model: l.model.trim() || null, space: l.space });
export const artKey = (l: { product_id: any; size_id: any; color: string; model: string; space: string }) => [l.product_id, l.size_id || 0, l.color.trim().toLowerCase(), l.model.trim().toLowerCase(), l.space].join('|');
export const useProducts = () => useLoad<any[]>(() => api.get('/store/products').then((r: any[]) => r.map((p) => ({ ...p, variant_id: p.id, label: p.name }))), []);
export const th = 'px-1.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-ink-500'; export const td = 'px-1.5 py-1.5 align-top';
export const ArtHead = () => <><th className={cx(th, 'sticky left-0 z-10 min-w-[170px] bg-stone-50')}>Produit</th><th className={th}>Catégorie</th><th className={th}>Taille</th><th className={th}>Couleur</th><th className={th}>Modèle</th><th className={th}>Espace</th></>;
/** Six premières colonnes d'une ligne d'article. Taille, couleur et modèle sont libres : la combinaison est créée si elle n'existe pas. */
export function ArtCells({ line: l, n, products, onChange, onNew }: { line: ArtLine; n: string; products: any[]; onChange: (p: Partial<ArtLine>) => void; onNew: () => void }) {
  const { can } = useApp(); const { meta } = useStore(); const p = products.find((x) => x.id === l.product_id); const sizes = useMemo(() => sizeOptions(meta, p?.category_id, p?.subcategory_id, [Number(l.size_id)]), [meta, p, l.size_id]);
  return <><td className={cx(td, 'sticky left-0 bg-white', p ? 'z-10' : 'z-20')}>{p ? <div className="flex items-start justify-between gap-2 py-1"><span>{p.name}<Muted className="block">{p.sku}</Muted></span><button type="button" className="text-xs text-brand-700 underline" onClick={() => onChange({ product_id: null })}>Changer</button></div> : <><VariantPicker items={products} placeholder={`Produit, ${n}`} info={(v) => `${int(v.qty)} en stock`} onPick={(v) => onChange({ product_id: v.id, space: l.space || v.destination, size_id: '' })} />{can('store.manage') && <button type="button" className="mt-1 text-xs text-brand-700 underline" onClick={onNew}>Nouveau produit</button>}</>}</td>
    <td className={td}><span className="block py-1.5">{p?.category}</span></td>
    <td className={td}>{p && <><Select className="!w-24 !px-1.5" aria-label={`Taille, ${n}`} value={l.size_id} onChange={(v) => onChange({ size_id: v })} placeholder="Aucune" options={sizes} /><NewSize label="Nouvelle" category={p.subcategory_id ?? p.category_id} onAdd={(id) => onChange({ size_id: String(id) })} /></>}</td>
    <td className={td}>{p && <input aria-label={`Couleur, ${n}`} maxLength={40} className={cx(inputCls, '!w-20 !px-1.5')} value={l.color} onChange={(e) => onChange({ color: e.target.value })} />}</td><td className={td}>{p && <input aria-label={`Modèle, ${n}`} maxLength={60} className={cx(inputCls, '!w-20 !px-1.5')} value={l.model} onChange={(e) => onChange({ model: e.target.value })} />}</td>
    <td className={td}>{p && <Select className="!w-[9.5rem] !px-1.5 !text-xs !leading-5" aria-label={`Espace, ${n}`} value={l.space} onChange={(v) => onChange({ space: v })} options={destOptions(meta)} />}</td></>;
}
/** Création d'un produit depuis une ligne ; il y est placé aussitôt. */
export function InlineProduct({ line, onClose, onDone }: { line: string | null; onClose: () => void; onDone: (p: any) => void }) { return line ? <ProductForm product={null} onClose={onClose} onDone={onDone} /> : null; }
export const AddLine = ({ onClick }: { onClick: () => void }) => <Button type="button" onClick={onClick}>+ Ajouter un article</Button>;
