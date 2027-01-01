import { useEffect, useState } from 'react';
import { Button, Field, Modal, Select, inputCls, cx } from './ui';
import { centsToInput, parseMad } from '../lib/format';
import { api, errorText } from '../lib/api';

export type FieldType = 'text' | 'textarea' | 'money' | 'moneySigned' | 'date' | 'select' | 'number' | 'checkbox' | 'email' | 'password' | 'file' | 'color';
export interface FieldSpec {
  name: string; label: string; type?: FieldType; required?: boolean; help?: string; half?: boolean;
  options?: { value: any; label: string }[]; placeholder?: string; step?: string; showIf?: (v: any) => boolean; disabled?: boolean;
}

/** Convertit les valeurs du formulaire vers la charge utile API (montants MAD -> centimes, vides -> null). */
export function toPayload(fields: FieldSpec[], v: Record<string, any>) {
  const out: Record<string, any> = {}; const errors: Record<string, string> = {};
  for (const f of fields) {
    if (f.showIf && !f.showIf(v)) { out[f.name] = null; continue; }
    let x = v[f.name];
    if (f.type === 'money' || f.type === 'moneySigned') {
      const c = parseMad(x ?? '');
      if (c != null && Number.isNaN(c)) { errors[f.name] = 'Montant invalide (ex. 12500,50)'; continue; }
      if (f.type === 'money' && c != null && c < 0) { errors[f.name] = 'Montant négatif interdit'; continue; }
      x = c;
    } else if (f.type === 'number') x = x === '' || x == null ? null : Number(String(x).replace(',', '.'));
    else if (f.type === 'checkbox') x = !!x;
    else if (f.type === 'select') x = x === '' || x == null ? null : (f.options?.find((o) => String(o.value) === String(x))?.value ?? x);
    else if (f.type === 'file') { x = x === '' || x == null ? null : Number(x); }
    else x = x === '' || x == null ? null : String(x).trim();
    if (f.required && (x == null || x === '')) { errors[f.name] = 'Champ obligatoire'; continue; }
    if (f.type === 'number' && x != null && Number.isNaN(x)) { errors[f.name] = 'Nombre invalide'; continue; }
    out[f.name] = x;
  }
  return { out, errors };
}

export function toForm(fields: FieldSpec[], row: Record<string, any> | null | undefined) {
  const v: Record<string, any> = {};
  for (const f of fields) {
    const x = row?.[f.name];
    v[f.name] = f.type === 'money' || f.type === 'moneySigned' ? centsToInput(x) : f.type === 'checkbox' ? !!x : x ?? '';
  }
  return v;
}

export function FieldInput({ f, value, onChange }: { f: FieldSpec; value: any; onChange: (v: any) => void }) {
  const [uploading, setUploading] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const t = f.type ?? 'text';
  if (t === 'textarea') return <textarea className={inputCls} rows={3} value={value ?? ''} onChange={(e) => onChange(e.target.value)} disabled={f.disabled} />;
  if (t === 'select') return <Select value={value} onChange={onChange} options={f.options ?? []} placeholder={f.placeholder ?? '— Choisir —'} disabled={f.disabled} />;
  if (t === 'checkbox') return <input type="checkbox" className="h-4 w-4 rounded border-stone-300 text-brand-700" checked={!!value} onChange={(e) => onChange(e.target.checked)} disabled={f.disabled} />;
  if (t === 'money' || t === 'moneySigned') return <div className="relative"><input inputMode="decimal" className={cx(inputCls, 'pr-12 text-right tabular-nums')} value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder ?? '0,00'} disabled={f.disabled} /><span className="pointer-events-none absolute right-2.5 top-1.5 text-xs text-ink-400">MAD</span></div>;
  if (t === 'file') return (
    <div className="flex items-center gap-2">
      <input type="file" accept=".pdf,.jpg,.jpeg,.png,.xlsx,.csv" className="block w-full text-xs file:mr-2 file:rounded file:border-0 file:bg-stone-100 file:px-2 file:py-1.5" disabled={uploading}
        onChange={async (e) => {
          const file = e.target.files?.[0]; if (!file) return;
          const fd = new FormData(); fd.append('file', file); setUploading(true);
          try { const a = await api.post('/attachments', fd); onChange(a.id); setFileName(a.filename); } catch (err) { alert(errorText(err)); } finally { setUploading(false); }
        }} />
      {uploading ? <span className="text-xs text-ink-500">Envoi…</span> : value ? <a className="whitespace-nowrap text-xs text-brand-700 underline" href={`/api/attachments/${value}`}>{fileName ?? `Pièce n° ${value}`}</a> : null}
    </div>
  );
  return <input type={t === 'color' ? 'color' : t} step={f.step} className={cx(inputCls, t === 'color' && 'h-9 p-1')} value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} disabled={f.disabled} />;
}

export function FormGrid({ fields, values, setValues, errors }: { fields: FieldSpec[]; values: any; setValues: (v: any) => void; errors: Record<string, string> }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {fields.filter((f) => !f.showIf || f.showIf(values)).map((f) => (
        <Field key={f.name} label={<>{f.label}{f.required && <span className="text-red-600"> *</span>}</>} help={f.help} error={errors[f.name]} className={f.half ? '' : 'sm:col-span-2'}>
          <FieldInput f={f} value={values[f.name]} onChange={(x) => setValues({ ...values, [f.name]: x })} />
        </Field>
      ))}
    </div>
  );
}

export function FormModal({ open, onClose, title, fields, initial, onSubmit, submitLabel = 'Enregistrer', extra, wide }:
  { open: boolean; onClose: () => void; title: string; fields: FieldSpec[]; initial?: any; onSubmit: (payload: any) => Promise<any>; submitLabel?: string; extra?: React.ReactNode; wide?: boolean }) {
  const [values, setValues] = useState<any>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setValues(toForm(fields, initial)); setErrors({}); setServerError(null); } }, [open]); // eslint-disable-line
  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const { out, errors } = toPayload(fields, values);
    setErrors(errors);
    if (Object.keys(errors).length) return;
    setBusy(true); setServerError(null);
    try { await onSubmit(out); onClose(); } catch (err) { setServerError(errorText(err)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={title} wide={wide}
      footer={<><Button onClick={onClose} type="button">Annuler</Button><Button variant="primary" onClick={() => submit()} disabled={busy}>{busy ? 'Enregistrement…' : submitLabel}</Button></>}>
      <form onSubmit={submit} noValidate>
        {serverError && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">{serverError}</div>}
        <FormGrid fields={fields} values={values} setValues={setValues} errors={errors} />
        {extra}
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}
