import { useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { useApp, useToast } from '../lib/hooks';
import { Button, Card, Field, inputCls, PageHeader, Select } from '../components/ui';
import { standalone } from '../lib/standalone';
import { OFFICIAL_LOGO_URL } from '../lib/logo';

export function Login() {
  const { refresh } = useApp();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState(false);
  useEffect(() => { api.get('/setup').then((r) => setSetup(r.needed)).catch(() => {}); }, []);
  if (setup) return <Setup onDone={() => setSetup(false)} />;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.post('/auth/login', { email, password }); await refresh(); } catch (x) { setErr(errorText(x)); } finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-brand-900 p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-lg bg-white p-6 shadow-xl">
        <div className="mb-5 flex items-center gap-4">
          <img src={OFFICIAL_LOGO_URL} alt="Logo officiel de Najah Souss" className="h-20 w-20 shrink-0 rounded-full object-cover shadow-md ring-2 ring-brand-100" />
          <div><div className="text-xs font-semibold uppercase tracking-wider text-brand-600">Najah Souss</div><h1 className="mt-1 text-xl font-semibold leading-tight">Contrôle de gestion, pilotage et management des risques</h1></div>
        </div>
        {err && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">{err}</div>}
        <div className="space-y-3">
          <Field label="Adresse électronique"><input className={inputCls} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
          <Field label="Mot de passe"><input className={inputCls} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          <Button variant="primary" className="w-full" disabled={busy}>{busy ? 'Connexion…' : 'Se connecter'}</Button>
        </div>
        {standalone.LoginExtra && <standalone.LoginExtra />}
      </form>
    </div>
  );
}

function Setup({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState({ club_name: '', level: 'amateur', admin_name: '', admin_email: '', admin_password: '' });
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    try { await api.post('/setup', v); onDone(); } catch (x) { setErr(errorText(x)); }
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-brand-900 p-4">
      <form onSubmit={submit} className="w-full max-w-md space-y-3 rounded-lg bg-white p-6 shadow-xl">
        <h1 className="text-lg font-semibold">Première installation</h1>
        <p className="text-sm text-ink-500">Créez votre club et son compte administrateur. Les catégories budgétaires et la bibliothèque de KPI sont initialisées et restent modifiables.</p>
        {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
        <Field label="Nom du club"><input className={inputCls} value={v.club_name} onChange={(e) => setV({ ...v, club_name: e.target.value })} required /></Field>
        <Field label="Niveau"><Select value={v.level} onChange={(x) => setV({ ...v, level: x })} options={[{ value: 'amateur', label: 'Amateur' }, { value: 'semi_professionnel', label: 'Semi-professionnel' }, { value: 'professionnel', label: 'Professionnel' }]} /></Field>
        <Field label="Nom de l'administrateur"><input className={inputCls} value={v.admin_name} onChange={(e) => setV({ ...v, admin_name: e.target.value })} required /></Field>
        <Field label="Courriel de l'administrateur"><input className={inputCls} type="email" value={v.admin_email} onChange={(e) => setV({ ...v, admin_email: e.target.value })} required /></Field>
        <Field label="Mot de passe" help="10 caractères minimum, dont au moins un chiffre."><input className={inputCls} type="password" value={v.admin_password} onChange={(e) => setV({ ...v, admin_password: e.target.value })} required /></Field>
        <Button variant="primary" className="w-full">Créer le club</Button>
        {standalone.LoginExtra && <standalone.LoginExtra />}
      </form>
    </div>
  );
}

export function Account() {
  const { me } = useApp(); const toast = useToast();
  const [v, setV] = useState({ current: '', next: '', confirm: '' }); const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    if (v.next !== v.confirm) return setErr('La confirmation ne correspond pas.');
    try { await api.post('/auth/password', { current: v.current, next: v.next }); setV({ current: '', next: '', confirm: '' }); toast('Mot de passe modifié. Les autres sessions ont été fermées.'); } catch (x) { setErr(errorText(x)); }
  };
  return (
    <>
      <PageHeader title="Mon compte" subtitle={`${me!.user.full_name} · ${me!.user.email} · ${me!.role_label}`} />
      <Card title="Modifier le mot de passe" className="max-w-md">
        <form onSubmit={submit} className="space-y-3">
          {err && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">{err}</div>}
          <Field label="Mot de passe actuel"><input className={inputCls} type="password" autoComplete="current-password" value={v.current} onChange={(e) => setV({ ...v, current: e.target.value })} /></Field>
          <Field label="Nouveau mot de passe" help="10 caractères minimum, dont au moins un chiffre."><input className={inputCls} type="password" autoComplete="new-password" value={v.next} onChange={(e) => setV({ ...v, next: e.target.value })} /></Field>
          <Field label="Confirmation"><input className={inputCls} type="password" autoComplete="new-password" value={v.confirm} onChange={(e) => setV({ ...v, confirm: e.target.value })} /></Field>
          <Button variant="primary">Enregistrer</Button>
        </form>
      </Card>
      <Card title="Permissions de votre rôle" className="mt-4 max-w-3xl"><div className="flex flex-wrap gap-1.5">{me!.permissions.map((p) => <code key={p} className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px]">{p}</code>)}</div></Card>
    </>
  );
}
