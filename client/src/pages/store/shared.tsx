// Store officiel : contexte (paramètres, libellés), actions avec justification, et composants communs aux sous-sections.
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, errorText, qs } from '../../lib/api';
import { useApp, useLoad, useToast } from '../../lib/hooks';
import { Badge, Button, Field, InfoTip, Select, cx, inputCls, useConfirm } from '../../components/ui';
import { centsToInput, dfr, mad, parseMad, Tone } from '../../lib/format';

export interface StoreMeta {
  initialized: boolean; settings: any; accounts: any[]; labels: any; categories: any[]; sizes: any[]; payment_methods: any[]; suppliers: { id: number; name: string; status: string }[]; sellers: { id: number; name: string }[]; today: string; school_ready: boolean; expense_categories?: any[]; departments?: any[];
}
export const StoreCtx = createContext<{ meta: StoreMeta; reload: () => void }>(null as any);
export const useStore = () => useContext(StoreCtx);

// ------------------------------------------------------------ Affichage
export const MISSING = <span className="text-sm font-medium text-amber-700">Données manquantes</span>;
export const NC = (why = 'aucune vente sur la période') => <span className="text-sm font-normal text-ink-500" title={why}>Non calculable</span>;
const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
export const int = (n: number | null | undefined) => (n == null ? '—' : nf0.format(n));
export const plural = (n: number, one: string, many = `${one}s`) => `${int(n)} ${Math.abs(n) > 1 ? many : one}`;
export const signed = (n: number) => (n > 0 ? `+${int(n)}` : int(n));
const TONE: Record<string, Record<string, Tone>> = {
  stock: { negatif: 'bad', rupture: 'bad', sous_seuil: 'warn', approche: 'info', ok: 'good' },
  product: { actif: 'good', inactif: 'neutral', epuise: 'bad', archive: 'neutral', supprime: 'neutral' },
  sale: { payee: 'good', partielle: 'warn', remboursee: 'neutral', partiellement_remboursee: 'info', annulee: 'neutral' },
  order: { en_attente: 'warn', confirmee: 'info', prete: 'info', livree: 'good', annulee: 'neutral' },
  po: { brouillon: 'neutral', en_attente: 'warn', validee: 'info', commandee: 'info', partielle: 'warn', receptionnee: 'good', annulee: 'neutral' },
  inventory: { en_cours: 'info', a_valider: 'warn', valide: 'good', annule: 'neutral' },
  conditions: { neuf: 'good', defectueux: 'bad', endommage: 'bad', en_attente: 'warn' },
};
export function State({ kind, value, children }: { kind: string; value: string; children?: ReactNode }) {
  const { meta } = useStore(); return <Badge tone={TONE[kind]?.[value] ?? 'neutral'}>{children ?? meta.labels[kind]?.[value] ?? value}</Badge>;
}
/** Espace de stock : première équipe, école de loisir, catégories de jeunes ou Store des fans. */
export function Destination({ value }: { value: string }) { const { meta } = useStore(); return <Badge tone={({ store: 'good', premiere: 'info', jeunes: 'neutral', ecole: 'warn' } as any)[value] ?? 'neutral'}>{meta.labels.destinations[value] ?? value}</Badge>; }
export const destOptions = (meta: StoreMeta) => Object.entries(meta.labels.destinations).map(([value, l]) => ({ value, label: l as string }));
/** Choix d'un espace dans les listes : chacun séparément, ou le stock consolidé du club. */
export const scopeOptions = (meta: StoreMeta) => [{ value: 'tous', label: 'Tout le club' }, ...destOptions(meta)];
/** Suppression d'une commande annulée : confirmation, corbeille ; si des traces l'empêchent, l'archivage est proposé. */
export function useDeleteOrder(path: 'purchase-orders' | 'orders') {
  const ask = useConfirm(); const toast = useToast();
  const archive = async (o: any) => { try { await api.post(`/store/${path}/${o.id}/archive`); toast(`Commande ${o.number} archivée`); return true; } catch (e) { toast(errorText(e), 'bad'); return false; } };
  const remove = async (o: any): Promise<boolean> => {
    const a = await ask({ title: `Supprimer la commande ${o.number} ?`, danger: true, confirmLabel: 'Supprimer', message: 'La commande annulée et ses articles disparaissent de la liste. Le stock, les mouvements et les finances ne changent pas. L’administrateur peut encore la restaurer depuis la corbeille.' }); if (!a.ok) return false;
    try { await api.post(`/store/${path}/${o.id}/delete`, {}); toast(`Commande ${o.number} supprimée`); return true; }
    catch (e: any) {
      const d = e instanceof ApiError ? e.details : null; if (!d?.can_archive) { toast(errorText(e), 'bad'); return false; }
      const b = await ask({ title: 'Suppression impossible', confirmLabel: 'Archiver la commande', message: e.message }); return b.ok ? archive(o) : false;
    }
  };
  return { remove, archive };
}
export const Muted = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cx('text-xs text-ink-500', className)}>{children}</span>;
export const Notice = ({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' | 'bad' | 'good' }) => (
  <div role={tone === 'bad' ? 'alert' : undefined} className={cx('rounded-md border px-3 py-2 text-sm', { info: 'border-sky-200 bg-sky-50 text-sky-900', warn: 'border-amber-200 bg-amber-50 text-amber-900', bad: 'border-red-200 bg-red-50 text-red-900', good: 'border-emerald-200 bg-emerald-50 text-emerald-900' }[tone])}>{children}</div>
);
/** Document servi par l'application (ticket, bon, rapport) : nouvel onglet, ou téléchargement dans la version autonome. */
export function DocLink({ href, children, primary, download }: { href: string; children: ReactNode; primary?: boolean; download?: boolean }) {
  return <a href={`/api${href}`} {...(download ? { download: '' } : { target: '_blank', rel: 'noopener' })} onClick={(e) => e.stopPropagation()}
    className={cx('inline-flex h-9 items-center justify-center rounded-md border px-3.5 text-sm font-medium', primary ? 'border-brand-700 bg-brand-700 text-white hover:bg-brand-800' : 'border-stone-300 bg-white text-ink-700 hover:bg-stone-50')}>{children}</a>;
}
export function Facts({ rows, cols = 3 }: { rows: [ReactNode, ReactNode][]; cols?: 2 | 3 | 4 }) {
  return <dl className={cx('grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm', { 2: '', 3: 'sm:grid-cols-3', 4: 'sm:grid-cols-4' }[cols])}>{rows.map(([k, v], i) => <div key={i} className="min-w-0"><dt className="text-[11px] font-medium text-ink-500">{k}</dt><dd className="break-words text-ink-900">{v ?? '—'}</dd></div>)}</dl>;
}
/** Petit tableau de lecture (détails, synthèses). */
export function Table({ head, rows, foot, empty = 'Aucune donnée.' }: { head: { h: ReactNode; r?: boolean; hide?: boolean }[]; rows: ReactNode[][]; foot?: ReactNode[]; empty?: string }) {
  const cell = (i: number) => cx('px-3 py-2 align-top', head[i].r && 'whitespace-nowrap text-right tabular-nums', head[i].hide && 'hidden md:table-cell');
  return (
    <div className="overflow-x-auto rounded-md border border-stone-200"><table className="min-w-full bg-white text-sm">
      <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-ink-500"><tr>{head.map((c, i) => <th key={i} scope="col" className={cx('px-3 py-2', c.r && 'text-right', c.hide && 'hidden md:table-cell')}>{c.h}</th>)}</tr></thead>
      <tbody className="divide-y divide-stone-100">{rows.map((r, i) => <tr key={i}>{r.map((x, j) => <td key={j} className={cell(j)}>{x ?? '—'}</td>)}</tr>)}{!rows.length && <tr><td colSpan={head.length} className="px-3 py-6 text-center text-ink-500">{empty}</td></tr>}</tbody>
      {foot && rows.length > 0 && <tfoot className="border-t border-stone-300 bg-stone-50 font-semibold"><tr>{foot.map((x, j) => <td key={j} className={cell(j)}>{x}</td>)}</tr></tfoot>}
    </table></div>
  );
}
export function Pager({ total, page, size, onPage }: { total: number; page: number; size: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return <div className="mt-2 flex items-center justify-between text-xs text-ink-500"><span>{plural(total, 'résultat')} au total</span><div className="flex items-center gap-1">
    <button className="rounded px-2 py-1 hover:bg-stone-100 disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹ Préc.</button><span>Page {page} / {pages}</span><button className="rounded px-2 py-1 hover:bg-stone-100 disabled:opacity-40" disabled={page >= pages} onClick={() => onPage(page + 1)}>Suiv. ›</button></div></div>;
}
/** Liste servie page par page : filtres et numéro de page ; un changement de filtre ramène à la première page. */
export function usePaged(path: string, filters: Record<string, any>, size = 50) {
  const key = JSON.stringify(filters); const [page, setPage] = useState(1); const last = useRef(key); const current = last.current === key ? page : 1;
  useEffect(() => { if (last.current !== key) { last.current = key; setPage(1); } }, [key]);
  const d = useLoad<any>(() => api.get(path + qs({ ...filters, limit: size, offset: (current - 1) * size })), [path, key, current]);
  return { ...d, page: current, setPage, size };
}
export function useDebounced<T>(v: T, ms = 250) { const [x, setX] = useState(v); useEffect(() => { const t = setTimeout(() => setX(v), ms); return () => clearTimeout(t); }, [v, ms]); return x; }
export const SearchBox = ({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) => <input type="search" className={cx(inputCls, 'max-w-xs')} aria-label={placeholder} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />;

// ------------------------------------------------------------ Actions
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
export interface Extra { force_note?: string; note?: string }
/**
 * Exécute une opération. Si le serveur exige une justification de l'administrateur (stock insuffisant, séparation des responsabilités),
 * elle est demandée puis l'opération est renvoyée avec ce motif ; il est conservé dans le registre et le journal d'audit.
 */
export function useAct() {
  const toast = useToast(); const ask = useConfirm(); const [busy, setBusy] = useState(false); const lock = useRef(false);
  const act = useCallback(async <T,>(fn: (extra: Extra) => Promise<T>, done?: string | ((r: T) => string), onError?: (m: string, e: any) => void): Promise<T | null> => {
    if (lock.current) return null; lock.current = true; setBusy(true);
    try {
      let extra: Extra = {};
      for (;;) {
        try { const r = await fn(extra); if (done) toast(typeof done === 'function' ? done(r) : done); return r; }
        catch (e: any) {
          const d = e instanceof ApiError ? e.details : null; const force = d?.code === 'stock_insuffisant' && d.can_force; const sep = d?.code === 'justification';
          if (!force && !sep) { const m = errorText(e); if (onError) onError(m, e); else toast(m, 'bad'); return null; }
          const a = await ask({ title: force ? 'Sortie supérieure au stock disponible' : 'Validation par l’auteur de l’opération', danger: true, confirmLabel: 'Autoriser et enregistrer', reason: 'required', reasonLabel: 'Justification obligatoire (10 caractères minimum), conservée dans le journal d’audit',
            message: <>{e.message}</> });
          if (!a.ok) return null; extra = { force_note: a.reason, note: a.reason };
        }
      }
    } finally { lock.current = false; setBusy(false); }
  }, [toast, ask]);
  return { act, busy };
}

/** Vrai si la séparation des responsabilités interdit à l'utilisateur de valider ce qu'il a créé (l'administrateur peut, avec justification). */
export function useOwn() { const { meta } = useStore(); const { me } = useApp(); return (createdBy: number | null) => !!meta.settings?.separation_duties && createdBy === me?.user.id && me?.user.role !== 'admin'; }

// ------------------------------------------------------------ Photo d'un produit
const photos = new Map<string, Promise<string | null>>();
const toDataUrl = (b: Blob) => new Promise<string>((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => ko(r.error); r.readAsDataURL(b); });
export function Photo({ productId, photoId, name, className }: { productId: number; photoId: number | null; name: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null); if (!photoId) return; let on = true; const k = `${productId}|${photoId}`;
    if (!photos.has(k)) photos.set(k, fetch(`/api/store/products/${productId}/photo?v=${photoId}`, { credentials: 'same-origin' }).then(async (r) => (r.ok ? toDataUrl(await r.blob()) : null)).catch(() => null));
    photos.get(k)!.then((u) => { if (on) setSrc(u); }); return () => { on = false; };
  }, [productId, photoId]);
  return src ? <img src={src} alt={name} className={cx('shrink-0 rounded object-cover ring-1 ring-stone-200', className)} />
    : <div aria-hidden className={cx('flex shrink-0 items-center justify-center rounded bg-brand-50 text-brand-700 ring-1 ring-brand-100', className)}><svg viewBox="0 0 24 24" className="h-1/2 w-1/2" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round"><path d="M8 4l4 2 4-2 5 4-3 3-1-1v10H7V10l-1 1-3-3 5-4z" /></svg></div>;
}
/** Réduit une photo avant l'envoi (800 px au plus, JPEG) : les photos de téléphone passent sans peser sur la base. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file); const k = Math.min(1, 800 / Math.max(bmp.width, bmp.height)); const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error('Photo illisible.'))), 'image/jpeg', 0.85));
}

// ------------------------------------------------------------ Saisie
export function Money({ value, onChange, disabled, label, className }: { value: string; onChange: (v: string) => void; disabled?: boolean; label: string; className?: string }) {
  const bad = Number.isNaN(parseMad(value)); return <input inputMode="decimal" aria-label={label} aria-invalid={bad} className={cx(inputCls, 'text-right tabular-nums', bad && 'border-red-500', className)} value={value} placeholder="0,00" disabled={disabled} onChange={(e) => onChange(e.target.value)} onFocus={(e) => e.target.select()} />;
}
export const cents = (s: string) => { const c = parseMad(s); return c == null || Number.isNaN(c) ? 0 : c; };
export const validMoney = (...s: string[]) => s.every((x) => { const c = parseMad(x); return !(c != null && (Number.isNaN(c) || c < 0)); });
export const Qty = ({ value, onChange, label, max, min = 1, className }: { value: string; onChange: (v: string) => void; label: string; max?: number; min?: number; className?: string }) => <input type="number" inputMode="numeric" min={min} max={max} step={1} aria-label={label} className={cx(inputCls, '!w-20 text-right tabular-nums', className)} value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ''))} onFocus={(e) => e.target.select()} />;
export const Warn = ({ errors }: { errors: string[] }) => (errors.length ? <Notice tone="warn"><ul className="space-y-0.5">{errors.map((e) => <li key={e}>{e}</li>)}</ul></Notice> : null);

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
export const matches = (q: string, ...fields: (string | null | undefined)[]) => { const t = norm(fields.filter(Boolean).join(' ')); return norm(q).split(/\s+/).filter(Boolean).every((w) => t.includes(w)); };
/** Mots de la recherche trouvés en entier : « polo M » propose la taille M avant les libellés qui contiennent seulement un « m ». */
const wholeWords = (q: string, label: string) => { const w = norm(label).split(/[^a-z0-9]+/); return norm(q).split(/\s+/).filter((t) => w.includes(t)).length; };
/** Recherche d'un article par nom, référence ou code-barres (la douchette valide avec Entrée). */
export function VariantPicker({ items, onPick, placeholder = 'Ajouter un produit : nom, référence ou code-barres', info, autoFocus }: { items: any[]; onPick: (v: any) => void; placeholder?: string; info?: (v: any) => ReactNode; autoFocus?: boolean }) {
  const [q, setQ] = useState(''); const [open, setOpen] = useState(false); const [at, setAt] = useState(0); const box = useRef<HTMLDivElement>(null);
  const list = useMemo(() => items.filter((v) => matches(q, v.label, v.sku, v.barcode, v.product_barcode, v.category)).map((v) => [v, wholeWords(q, v.label)] as const).sort((a, b) => b[1] - a[1]).map(([v]) => v).slice(0, 40), [items, q]);
  useEffect(() => { const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const pick = (v: any) => { onPick(v); setQ(''); setAt(0); setOpen(false); };
  return (
    <div ref={box} className="relative">
      <input type="text" role="combobox" aria-expanded={open} aria-label={placeholder} autoFocus={autoFocus} className={inputCls} placeholder={placeholder} value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, list.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)); } else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
          else if (e.key === 'Enter') { e.preventDefault(); const t = q.trim(); const exact = t ? items.filter((v) => v.barcode === t) : []; const v = exact.length === 1 ? exact[0] : list[at]; if (t && v) pick(v); }
        }} />
      {open && <ul role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-stone-200 bg-white py-1 shadow-lg">
        {list.map((v, i) => <li key={v.variant_id} role="option" aria-selected={i === at}><button type="button" className={cx('flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm', i === at ? 'bg-brand-50' : 'hover:bg-stone-50')} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(v)}><span className="min-w-0"><span className="text-ink-900">{v.label}</span> <Muted>{v.sku}</Muted></span><span className="shrink-0 text-xs tabular-nums text-ink-600">{info ? info(v) : `${int(v.available)} libre${v.available > 1 ? 's' : ''}`}</span></button></li>)}
        {!list.length && <li className="px-3 py-3 text-sm text-ink-500">Aucun article ne correspond.</li>}
      </ul>}
    </div>
  );
}

// ------------------------------------------------------------ Client
export function CustomerPicker({ value, onChange, optional = true }: { value: any | null; onChange: (k: any | null) => void; optional?: boolean }) {
  const [q, setQ] = useState(''); const dq = useDebounced(q.trim()); const [create, setCreate] = useState(false); const [list, setList] = useState<any[] | null>(null);
  useEffect(() => { if (dq.length < 2) return void setList(null); let on = true; api.get<any[]>('/store/customers/search' + qs({ q: dq })).then((r) => on && setList(r)).catch(() => on && setList([])); return () => { on = false; }; }, [dq]);
  if (value) return <div className="flex items-center justify-between gap-2 rounded-md border border-stone-200 bg-stone-50 px-3 py-1.5 text-sm"><span className="min-w-0"><b className="font-medium">{value.name}</b> <Muted>{value.code}{value.credit_cents ? ` · avoir ${mad(value.credit_cents)}` : ''}</Muted></span><button type="button" className="text-xs text-brand-700 underline" onClick={() => onChange(null)}>Changer</button></div>;
  if (create) return <QuickCustomer initial={q} onCancel={() => setCreate(false)} onDone={(k) => { setCreate(false); setQ(''); onChange(k); }} />;
  return (
    <div className="relative"><div className="flex gap-2"><input className={inputCls} aria-label="Rechercher un client" placeholder={optional ? 'Client (facultatif) : nom, téléphone, n° de commande' : 'Nom, téléphone ou n° de commande'} value={q} onChange={(e) => setQ(e.target.value)} /><Button type="button" onClick={() => setCreate(true)}>Nouveau</Button></div>
      {list && <ul className="absolute z-30 mt-1 w-full rounded-md border border-stone-200 bg-white py-1 shadow-lg">{list.map((k) => <li key={k.id}><button type="button" className="flex w-full justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-brand-50" onClick={() => { onChange(k); setQ(''); setList(null); }}><span>{k.name}</span><Muted>{k.code} · {k.phone ?? 'sans téléphone'}</Muted></button></li>)}{!list.length && <li className="px-3 py-2 text-sm text-ink-500">Aucun client trouvé.</li>}</ul>}</div>
  );
}
function QuickCustomer({ initial, onDone, onCancel }: { initial: string; onDone: (k: any) => void; onCancel: () => void }) {
  const digits = /^[+\d][\d\s]*$/.test(initial.trim()); const [f, setF] = useState({ last_name: digits ? '' : initial.trim(), first_name: '', phone: digits ? initial.trim() : '' }); const { act, busy } = useAct(); const [err, setErr] = useState('');
  const save = () => act(() => api.post('/store/customers', f), 'Client enregistré', setErr).then((k) => k && onDone({ ...k, credit_cents: 0 }));
  return <div className="space-y-2 rounded-md border border-stone-200 bg-stone-50 p-3">{err && <Notice tone="bad">{err}</Notice>}
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{([['last_name', 'Nom *'], ['first_name', 'Prénom'], ['phone', 'Téléphone']] as const).map(([k, l]) => <Field key={k} label={l}><input className={inputCls} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}</div>
    <div className="flex justify-end gap-2"><Button type="button" size="sm" onClick={onCancel}>Annuler</Button><Button type="button" size="sm" variant="primary" disabled={busy || f.last_name.trim().length < 2} onClick={save}>Créer le client</Button></div></div>;
}

// ------------------------------------------------------------ Lignes de vente ou de commande
export interface Line { variant_id: number; label: string; sku: string; qty: string; price: string; list_price: number; discount: string; available: number }
export const addLine = (lines: Line[], v: any): Line[] => (lines.some((l) => l.variant_id === v.variant_id) ? lines.map((l) => (l.variant_id === v.variant_id ? { ...l, qty: String((Number(l.qty) || 0) + 1) } : l))
  : [...lines, { variant_id: v.variant_id, label: v.label, sku: v.sku, qty: '1', price: centsToInput(v.price_cents), list_price: v.price_cents, discount: '', available: v.available }]);
export const totalsOf = (lines: Line[], discount = '') => { const gross = lines.reduce((a, l) => a + (Number(l.qty) || 0) * cents(l.price), 0); const d = lines.reduce((a, l) => a + cents(l.discount), 0) + cents(discount); return { gross, discount: d, net: gross - d, units: lines.reduce((a, l) => a + (Number(l.qty) || 0), 0) }; };
export const toLines = (lines: Line[]) => lines.map((l) => ({ variant_id: l.variant_id, qty: Number(l.qty), unit_price_cents: cents(l.price), discount_cents: cents(l.discount) || null }));
export const lineErrors = (lines: Line[], discount = '') => [!lines.length && 'Ajoutez au moins un produit.', lines.some((l) => !(Number(l.qty) > 0)) && 'Chaque quantité doit être d’au moins 1.', !validMoney(...lines.flatMap((l) => [l.price, l.discount]), discount) && 'Un montant est invalide (exemple : 125,50).', lines.some((l) => !cents(l.price)) && 'Chaque prix doit être supérieur à zéro.', lines.length > 0 && totalsOf(lines, discount).net <= 0 && 'La remise atteint ou dépasse le montant de la vente.'].filter(Boolean) as string[];
export function Lines({ lines, onChange, editPrice, withDiscount = true }: { lines: Line[]; onChange: (l: Line[]) => void; editPrice: boolean; withDiscount?: boolean }) {
  const set = (id: number, p: Partial<Line>) => onChange(lines.map((l) => (l.variant_id === id ? { ...l, ...p } : l)));
  return <ul className="divide-y divide-stone-100">{lines.map((l) => { const n = Number(l.qty) || 0; return (
    <li key={l.variant_id} className="py-2.5">
      <div className="flex items-start justify-between gap-2"><div className="min-w-0 text-sm"><span className="font-medium text-ink-900">{l.label}</span> <Muted>{l.sku}</Muted>{n > l.available && <div className="text-xs font-medium text-red-700">{l.available > 0 ? `${int(l.available)} seulement disponible${l.available > 1 ? 's' : ''}` : 'Plus de stock disponible'}</div>}</div>
        <button type="button" className="rounded px-1.5 text-ink-500 hover:bg-stone-100 hover:text-red-700" aria-label={`Retirer ${l.label}`} onClick={() => onChange(lines.filter((x) => x.variant_id !== l.variant_id))}>✕</button></div>
      <div className="mt-1.5 flex flex-wrap items-end gap-2">
        <div className="flex items-center rounded-md border border-stone-300"><button type="button" aria-label="Diminuer" className="h-8 w-8 text-ink-600 hover:bg-stone-50 disabled:opacity-40" disabled={n <= 1} onClick={() => set(l.variant_id, { qty: String(n - 1) })}>−</button><input aria-label={`Quantité, ${l.label}`} inputMode="numeric" className="h-8 w-11 border-x border-stone-200 text-center text-sm tabular-nums focus:outline-none focus:ring-1 focus:ring-brand-500" value={l.qty} onChange={(e) => set(l.variant_id, { qty: e.target.value.replace(/\D/g, '') })} /><button type="button" aria-label="Augmenter" className="h-8 w-8 text-ink-600 hover:bg-stone-50" onClick={() => set(l.variant_id, { qty: String(n + 1) })}>+</button></div>
        <Field label="Prix" className="w-24">{editPrice ? <Money label={`Prix, ${l.label}`} value={l.price} onChange={(v) => set(l.variant_id, { price: v })} /> : <div className="py-1.5 text-right text-sm tabular-nums">{centsToInput(cents(l.price))}</div>}</Field>
        {withDiscount && <Field label="Remise" className="w-24"><Money label={`Remise, ${l.label}`} value={l.discount} onChange={(v) => set(l.variant_id, { discount: v })} /></Field>}
        <div className="ml-auto pb-1.5 text-right text-sm font-medium tabular-nums">{mad(n * cents(l.price) - cents(l.discount))}</div>
      </div>
    </li>); })}</ul>;
}

// ------------------------------------------------------------ Règlements (plusieurs modes possibles, avoirs compris)
export interface Pay { key: string; method_id: number | null; credit?: { id: number; number: string; rest_cents: number }; amount: string; reference: string; tendered: string }
export const payTotal = (p: Pay[]) => p.reduce((a, x) => a + cents(x.amount), 0);
export const toPayments = (p: Pay[]) => p.filter((x) => cents(x.amount) > 0).map((x) => ({ method_id: x.credit ? null : x.method_id, credit_note_id: x.credit?.id ?? null, amount_cents: cents(x.amount), reference: x.reference.trim() || null, tendered_cents: cents(x.tendered) || null }));
export const payErrors = (p: Pay[], due: number) => [!validMoney(...p.flatMap((x) => [x.amount, x.tendered])) && 'Un montant réglé est invalide.', payTotal(p) > due && 'Les règlements dépassent le montant à payer.', p.some((x) => cents(x.tendered) > 0 && cents(x.tendered) < cents(x.amount)) && 'La somme remise est inférieure au montant encaissé.', p.some((x) => x.credit && cents(x.amount) > x.credit.rest_cents) && 'Un avoir est utilisé au-delà de son solde.'].filter(Boolean) as string[];
/** Le premier règlement suit le montant dû tant qu'il n'a pas été modifié à la main. */
export function usePayments(due: number) {
  const { meta } = useStore(); const methods = meta.payment_methods.filter((m) => m.active); const first = () => [{ key: newKey(), method_id: methods[0]?.id ?? null, amount: '', reference: '', tendered: '' } as Pay];
  const [rows, setRows] = useState<Pay[]>(first); const [touched, setTouched] = useState(false);
  const shown = useMemo(() => (touched ? rows : rows.map((r, i) => (i === rows.length - 1 && !r.credit ? { ...r, amount: due > 0 ? centsToInput(Math.max(0, due - payTotal(rows.slice(0, -1)))) : '' } : r))), [rows, touched, due]);
  return { rows: shown, set: (r: Pay[], manual = true) => { setRows(r); if (manual) setTouched(true); }, reset: () => { setRows(first()); setTouched(false); }, touched };
}
export function Payments({ state, due, customer, allowCredit = true }: { state: ReturnType<typeof usePayments>; due: number; customer?: any | null; allowCredit?: boolean }) {
  const { meta } = useStore(); const methods = meta.payment_methods.filter((m) => m.active); const { rows } = state; const [credit, setCredit] = useState(false); const rest = due - payTotal(rows);
  const set = (k: string, p: Partial<Pay>, manual = true) => state.set(rows.map((r) => (r.key === k ? { ...r, ...p } : r)), manual || state.touched);
  return (
    <div className="space-y-2">
      {rows.map((r) => { const m = methods.find((x) => x.id === r.method_id); const change = cents(r.tendered) - cents(r.amount); return (
        <div key={r.key} className="rounded-md border border-stone-200 p-2.5">
          <div className="flex items-end gap-2">
            {r.credit ? <div className="flex-1 pb-1.5 text-sm"><b className="font-medium">Avoir {r.credit.number}</b> <Muted>solde {mad(r.credit.rest_cents)}</Muted></div>
              : <Field label="Mode de paiement" className="flex-1"><Select value={r.method_id} onChange={(v) => set(r.key, { method_id: Number(v), tendered: '' }, false)} options={methods.map((x) => ({ value: x.id, label: x.label }))} /></Field>}
            <Field label="Montant" className="w-28"><Money label="Montant réglé" value={r.amount} onChange={(v) => set(r.key, { amount: v })} /></Field>
            {rows.length > 1 && <button type="button" className="mb-1.5 rounded px-1.5 text-ink-500 hover:bg-stone-100" aria-label="Retirer ce règlement" onClick={() => state.set(rows.filter((x) => x.key !== r.key))}>✕</button>}
          </div>
          {!r.credit && <div className="mt-2 flex flex-wrap items-end gap-2">{m?.code === 'especes' ? <><Field label="Somme remise" className="w-28"><Money label="Somme remise par le client" value={r.tendered} onChange={(v) => set(r.key, { tendered: v }, false)} /></Field>{change > 0 && cents(r.tendered) > 0 && <div className="pb-1.5 text-sm">À rendre : <b className="tabular-nums">{mad(change)}</b></div>}</> : <Field label="Référence (facultatif)" className="flex-1"><input className={inputCls} value={r.reference} onChange={(e) => set(r.key, { reference: e.target.value }, false)} /></Field>}</div>}
        </div>); })}
      <div className="flex flex-wrap gap-3 text-xs">
        <button type="button" className="text-brand-700 underline" onClick={() => state.set([...rows, { key: newKey(), method_id: methods.find((m) => !rows.some((r) => r.method_id === m.id))?.id ?? methods[0]?.id ?? null, amount: rest > 0 ? centsToInput(rest) : '', reference: '', tendered: '' }])}>Ajouter un autre mode de paiement</button>
        {allowCredit && <button type="button" className="text-brand-700 underline" onClick={() => setCredit(!credit)}>Utiliser un avoir</button>}
      </div>
      {credit && <CreditPicker customer={customer} used={rows.flatMap((r) => (r.credit ? [r.credit.id] : []))} onPick={(n) => { const use = Math.min(n.rest_cents, due); const others = rows.filter((r) => r.credit); const left = Math.max(0, due - payTotal(others) - use); setCredit(false); const cash = rows.find((r) => !r.credit); state.set([...others, { key: newKey(), method_id: null, credit: n, amount: centsToInput(Math.min(use, due - payTotal(others))), reference: '', tendered: '' }, ...(left > 0 ? [{ ...(cash ?? { key: newKey(), method_id: methods[0]?.id ?? null, reference: '' }), amount: centsToInput(left), tendered: '' } as Pay] : [])]); }} />}
      {rest !== 0 && due > 0 && <div className={cx('text-sm font-medium', rest > 0 ? 'text-amber-800' : 'text-red-700')}>{rest > 0 ? `Reste à payer : ${mad(rest)}` : `Trop-perçu : ${mad(-rest)}`}</div>}
    </div>
  );
}
function CreditPicker({ customer, used, onPick }: { customer?: any | null; used: number[]; onPick: (n: any) => void }) {
  const [q, setQ] = useState(''); const dq = useDebounced(q.trim()); const d = useLoad<any[]>(() => (customer || dq.length >= 3 ? api.get('/store/credit-notes' + qs({ open: 1, customer: customer?.id, q: dq })) : Promise.resolve([])), [customer?.id, dq]); const list = (d.data ?? []).filter((n) => !used.includes(n.id));
  return <div className="rounded-md border border-stone-200 bg-stone-50 p-2.5"><input className={inputCls} aria-label="Numéro de l’avoir" placeholder="Numéro de l’avoir ou nom du client" value={q} onChange={(e) => setQ(e.target.value)} />
    <ul className="mt-1">{list.slice(0, 8).map((n) => <li key={n.id}><button type="button" className="flex w-full justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-brand-50" onClick={() => onPick(n)}><span>{n.number} <Muted>{n.customer ?? 'client non identifié'} · émis le {dfr(n.issued_on)}</Muted></span><b className="font-medium tabular-nums">{mad(n.rest_cents)}</b></button></li>)}{!list.length && !d.loading && <li className="px-2 py-1.5 text-xs text-ink-500">{customer || dq.length >= 3 ? 'Aucun avoir disponible.' : 'Saisissez au moins 3 caractères.'}</li>}</ul></div>;
}

// ------------------------------------------------------------ Période et filtres
export const PERIODS = [{ value: 'today', label: 'Aujourd’hui' }, { value: 'week', label: 'Cette semaine' }, { value: 'month', label: 'Ce mois' }, { value: 'year', label: 'Cette année' }, { value: 'custom', label: 'Période personnalisée' }];
export interface Filters { period: string; from: string; to: string; product: string; category: string; seller: string; supplier: string }
export function useFilters(initial: Partial<Filters> = {}) { const { meta } = useStore(); return useState<Filters>({ period: 'month', from: meta.today.slice(0, 8) + '01', to: meta.today, product: '', category: '', seller: '', supplier: '', ...initial }); }
export const filterQs = (f: Filters) => ({ ...f, from: f.period === 'custom' ? f.from : '', to: f.period === 'custom' ? f.to : '' });
export function FilterBar({ value: f, onChange, show = ['product', 'category', 'seller'], period = true, children }: { value: Filters; onChange: (f: Filters) => void; show?: string[]; period?: boolean; children?: ReactNode }) {
  const { meta } = useStore(); const products = useLoad<any[]>(() => (show.includes('product') ? api.get('/store/products') : Promise.resolve([])), []); const set = (p: Partial<Filters>) => onChange({ ...f, ...p });
  const sel = (k: keyof Filters, all: string, options: { value: any; label: string }[]) => <Select className="!w-[calc(50%-4px)] sm:!w-48" aria-label={all} value={f[k]} onChange={(v) => set({ [k]: v })} placeholder={all} options={options} />;
  return <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-stone-200 bg-white p-3">
    {period && <Select className="!w-[calc(50%-4px)] sm:!w-48" aria-label="Période" value={f.period} onChange={(v) => set({ period: v })} options={PERIODS} />}
    {period && f.period === 'custom' && <><Field label="Du"><input type="date" className={inputCls} value={f.from} onChange={(e) => e.target.value && set({ from: e.target.value })} /></Field><Field label="Au"><input type="date" className={inputCls} value={f.to} onChange={(e) => e.target.value && set({ to: e.target.value })} /></Field></>}
    {show.includes('product') && sel('product', 'Tous les produits', (products.data ?? []).map((p) => ({ value: p.id, label: p.name })))}
    {show.includes('category') && sel('category', 'Toutes les catégories', catOptions(meta))}
    {show.includes('seller') && meta.sellers.length > 0 && sel('seller', 'Tous les vendeurs', meta.sellers.map((s) => ({ value: s.id, label: s.name })))}
    {show.includes('supplier') && meta.suppliers.length > 0 && sel('supplier', 'Tous les fournisseurs', meta.suppliers.map((s) => ({ value: s.id, label: s.name })))}
    {children}
  </div>;
}
export const catOptions = (meta: StoreMeta, main = false) => { const top = meta.categories.filter((c) => !c.parent_id && c.active); return top.flatMap((c) => [{ value: c.id, label: c.name }, ...(main ? [] : meta.categories.filter((s) => s.parent_id === c.id && s.active).map((s) => ({ value: s.id, label: `   ${s.name}` })))]); };
export const Tip = InfoTip;
