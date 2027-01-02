import { ReactNode, useEffect, useRef, useState, createContext, useContext, useCallback } from 'react';
import { label, TONES } from '../lib/format';

export function cx(...c: (string | false | null | undefined)[]) { return c.filter(Boolean).join(' '); }

type BtnVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export function Button({ variant = 'secondary', size = 'md', className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'md' }) {
  const v = {
    primary: 'bg-brand-700 text-white hover:bg-brand-800 border-brand-700',
    secondary: 'bg-white text-ink-700 hover:bg-stone-50 border-stone-300',
    danger: 'bg-white text-red-700 hover:bg-red-50 border-red-300',
    ghost: 'bg-transparent text-ink-600 hover:bg-stone-100 border-transparent',
  }[variant];
  return <button {...p} className={cx('inline-flex items-center justify-center gap-1.5 rounded-md border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1',
    size === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3.5 text-sm', v, className)} />;
}

export function Card({ title, actions, children, className, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={cx('rounded-lg border border-stone-200 bg-white', className)}>
      {(title || actions) && <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 px-4 py-3"><h2 className="text-sm font-semibold text-ink-900">{title}</h2><div className="flex flex-wrap gap-2">{actions}</div></header>}
      <div className={pad ? 'p-4' : ''}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions, logo }: { title: string; subtitle?: ReactNode; actions?: ReactNode; logo?: string | null }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="flex items-center gap-3">{logo && <img src={logo} alt="" aria-hidden="true" className="h-12 w-12 shrink-0 rounded-full object-cover ring-1 ring-stone-200" />}
        <div><h1 className="text-xl font-semibold tracking-tight text-ink-900">{title}</h1>{subtitle && <p className="mt-1 text-sm text-ink-500">{subtitle}</p>}</div></div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const toneCls = { neutral: 'bg-stone-100 text-ink-600 ring-stone-200', good: 'bg-emerald-50 text-emerald-800 ring-emerald-200', warn: 'bg-amber-50 text-amber-800 ring-amber-200', bad: 'bg-red-50 text-red-800 ring-red-200', info: 'bg-sky-50 text-sky-800 ring-sky-200' };
export function Badge({ status, children, tone }: { status?: string; children?: ReactNode; tone?: keyof typeof toneCls }) {
  const t = tone ?? TONES[status ?? ''] ?? 'neutral';
  return <span className={cx('inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset', toneCls[t])}>{children ?? label(status)}</span>;
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean | 'xl' }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    ref.current?.querySelector<HTMLElement>('input,select,textarea,button')?.focus();
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-900/40 p-3 sm:p-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cx('w-full rounded-lg bg-white shadow-xl', wide === 'xl' ? 'max-w-7xl' : wide ? 'max-w-4xl' : 'max-w-xl')}>
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
          <h3 className="text-base font-semibold">{title}</h3>
          <button onClick={onClose} className="rounded p-1 text-ink-500 hover:bg-stone-100" aria-label="Fermer">✕</button>
        </div>
        <div className="max-h-[75vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-stone-200 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ Confirmation (avec motif optionnel)
type ConfirmOpts = { title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; reason?: boolean | 'required'; reasonLabel?: string };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<{ ok: boolean; reason?: string }>>(async () => ({ ok: false }));
export const useConfirm = () => useContext(ConfirmCtx);
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (r: { ok: boolean; reason?: string }) => void }) | null>(null);
  const [reason, setReason] = useState('');
  const ask = useCallback((o: ConfirmOpts) => new Promise<{ ok: boolean; reason?: string }>((resolve) => { setReason(''); setState({ ...o, resolve }); }), []);
  const close = (ok: boolean) => { state?.resolve({ ok, reason: reason.trim() || undefined }); setState(null); };
  const needReason = state?.reason === 'required';
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <Modal open={!!state} onClose={() => close(false)} title={state?.title ?? ''}
        footer={<><Button onClick={() => close(false)}>Annuler</Button><Button variant={state?.danger ? 'danger' : 'primary'} disabled={needReason && reason.trim().length < 5} onClick={() => close(true)}>{state?.confirmLabel ?? 'Confirmer'}</Button></>}>
        <div className="space-y-3 text-sm text-ink-700">
          <div>{state?.message}</div>
          {state?.reason && <Field label={state.reasonLabel ?? (needReason ? 'Motif (obligatoire, 5 caractères minimum)' : 'Motif / commentaire')}><textarea className={inputCls} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        </div>
      </Modal>
    </ConfirmCtx.Provider>
  );
}

// ------------------------------------------------------------ Champs
export const inputCls = 'block w-full rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-sm text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-stone-50 disabled:text-ink-500';
export function Field({ label, help, error, children, className }: { label: ReactNode; help?: ReactNode; error?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      <span className="mb-1 block text-xs font-medium text-ink-600">{label}</span>
      {children}
      {help && !error && <span className="mt-1 block text-[11px] text-ink-500">{help}</span>}
      {error && <span className="mt-1 block text-[11px] text-red-700">{error}</span>}
    </label>
  );
}
export function Select({ value, onChange, options, placeholder, className, ...p }: { value: any; onChange: (v: string) => void; options: { value: any; label: string }[]; placeholder?: string } & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value'>) {
  return (
    <select {...p} className={cx(inputCls, 'pr-8', className)} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={String(o.value)} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Spinner({ text = 'Chargement…' }: { text?: string }) { return <div className="flex items-center gap-2 py-8 text-sm text-ink-500"><span className="h-4 w-4 animate-spin rounded-full border-2 border-stone-300 border-t-brand-600" />{text}</div>; }
export function ErrorBox({ error, onRetry }: { error: any; onRetry?: () => void }) {
  return <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">{error?.message ?? String(error)} {onRetry && <button className="ml-2 underline" onClick={onRetry}>Réessayer</button>}</div>;
}
export function Empty({ children }: { children: ReactNode }) { return <div className="rounded-md border border-dashed border-stone-300 px-4 py-8 text-center text-sm text-ink-500">{children}</div>; }

export function InfoTip({ children, label = 'Définition' }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <span ref={ref} className="relative inline-block">
      <button type="button" aria-label={label} onClick={(e) => { e.stopPropagation(); e.preventDefault(); setOpen(!open); }} className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-stone-300 text-[10px] font-semibold text-ink-500 hover:bg-stone-100">i</button>
      {open && <span onClick={(e) => e.stopPropagation()} className="absolute left-1/2 top-6 z-40 block w-72 -translate-x-1/2 cursor-default rounded-md border border-stone-200 bg-white p-3 text-left text-xs font-normal leading-relaxed text-ink-700 shadow-lg sm:left-0 sm:translate-x-0">{children}</span>}
    </span>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { value: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto border-b border-stone-200" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}
          className={cx('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium', value === t.value ? 'border-brand-600 text-brand-800' : 'border-transparent text-ink-500 hover:text-ink-700')}>{t.label}</button>
      ))}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return <div className="rounded-md border border-stone-200 bg-white px-3 py-2.5"><div className="text-[11px] font-medium uppercase tracking-wide text-ink-500">{label}</div><div className="mt-0.5 text-base font-semibold tabular-nums">{value}</div>{hint && <div className="text-[11px] text-ink-500">{hint}</div>}</div>;
}
