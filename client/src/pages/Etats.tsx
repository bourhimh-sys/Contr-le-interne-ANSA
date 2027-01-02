// États PDF : l'utilisateur coche les états qu'il veut, choisit la période et les filtres, puis télécharge un PDF unique
// ou un fichier par état. La liste proposée dépend de ses droits ; le serveur applique de nouveau droits et périmètre.
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useApp, useLoad, useToast } from '../lib/hooks';
import { useRef_, opts } from '../lib/refs';
import { useClubLogo } from '../lib/logo';
import { Button, Card, Field, PageHeader, Select, Spinner, ErrorBox, inputCls, cx } from '../components/ui';
import { dfr, monthLabel } from '../lib/format';
import { ProductsField, StoreCard, useStoreFilters } from './etats-store';

type Etat = { key: string; group: string; label: string; description: string };
const LS = 'cdg.etats.selection';
const read = () => { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch { return null; } };
const write = (v: any) => { try { localStorage.setItem(LS, JSON.stringify(v)); } catch { /* stockage indisponible */ } };

const endOfMonth = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
function rangeOf(kind: string, month: string, season: any, custom: { from: string; to: string }) {
  const m = month.slice(0, 7) + '-01';
  if (kind === 'mois') return { from: m, to: endOfMonth(m) };
  if (kind === 'trimestre') { const mo = +m.slice(5, 7); const q0 = mo - ((mo - 1) % 3); const f = `${m.slice(0, 4)}-${String(q0).padStart(2, '0')}-01`; return { from: f, to: endOfMonth(`${m.slice(0, 4)}-${String(q0 + 2).padStart(2, '0')}-01`) }; }
  if (kind === 'saison_date') { const t = new Date().toISOString().slice(0, 10); return { from: season?.start_date ?? '', to: season && t < season.end_date && t > season.start_date ? t : season?.end_date ?? '' }; }
  if (kind === 'saison') return { from: season?.start_date ?? '', to: season?.end_date ?? '' };
  return custom;
}

async function postPdf(body: any): Promise<{ blob: Blob; name: string }> {
  const r = await fetch('/api/etats/pdf', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { let msg = `Erreur ${r.status}`; try { msg = (await r.json()).error ?? msg; } catch { /* réponse non JSON */ } throw new ApiError(r.status, msg); }
  const cd = r.headers.get('content-disposition') || '';
  return { blob: await r.blob(), name: decodeURIComponent(cd.match(/filename="([^"]+)"/)?.[1] || 'etats.pdf') };
}
function save(blob: Blob, name: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

export default function Etats() {
  const { can, me, seasons, seasonId, month } = useApp(); const toast = useToast(); const logo = useClubLogo();
  const cat = useLoad(() => api.get<Etat[]>('/etats'), []);
  const deps = useRef_('/departments'); const teams = useRef_(can('sport.read') ? '/teams' : null); const ycats = useRef_(can('youth.read') ? '/youth-categories' : null);
  const saved = read();
  const [sel, setSel] = useState<string[]>(saved?.sel ?? []);
  const [kind, setKind] = useState<string>(saved?.kind ?? 'mois');
  const [sid, setSid] = useState<any>(seasonId);
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [dep, setDep] = useState(''); const [team, setTeam] = useState(''); const [ycat, setYcat] = useState('');
  const [mode, setMode] = useState<'un' | 'plusieurs'>(saved?.mode ?? 'un');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (!sid && seasonId) setSid(seasonId); }, [seasonId]); // eslint-disable-line
  useEffect(() => { write({ sel, kind, mode }); }, [sel, kind, mode]);
  const season = seasons.find((s: any) => String(s.id) === String(sid)) ?? null;
  const range = rangeOf(kind, month, season, custom);
  const list = cat.data ?? []; const [sp] = useSearchParams(); const shop = list.filter((e) => e.key.startsWith('store_')).map((e) => e.key); const sf = useStoreFilters(shop.length > 0); const [prods, setProds] = useState<number[]>([]);
  const valid = sel.filter((k) => list.some((e) => e.key === k));
  const groups = useMemo(() => Array.from(new Set(list.map((e) => e.group))), [list]);
  const toggle = (k: string) => setSel(sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k]);
  const setGroup = (g: string, on: boolean) => { const ks = list.filter((e) => e.group === g).map((e) => e.key); setSel(on ? Array.from(new Set([...sel, ...ks])) : sel.filter((k) => !ks.includes(k))); };
  const ok = valid.length > 0 && !!sid && !!range.from && !!range.to && range.from <= range.to;

  const body = (keys: string[]) => ({ etats: keys, season_id: Number(sid), from: range.from, to: range.to, department_id: dep ? Number(dep) : null, team_id: team ? Number(team) : null, youth_category_id: ycat ? Number(ycat) : null, product_ids: prods.length ? prods : null });
  const runStore = async (b: any, action: 'telecharger' | 'ouvrir') => { setBusy(action); try { const r = await postPdf(b); if (action === 'ouvrir') show(r); else { save(r.blob, r.name); toast('PDF téléchargé.'); } } catch (e: any) { toast(e?.message ?? String(e), 'bad'); } finally { setBusy(null); } };
  const show = (r: { blob: Blob; name: string }) => { const u = URL.createObjectURL(r.blob); const w = window.open(u, '_blank'); if (!w) save(r.blob, r.name); setTimeout(() => URL.revokeObjectURL(u), 60_000); };
  const run = async (action: 'telecharger' | 'ouvrir') => {
    const ordered = list.filter((e) => valid.includes(e.key)).map((e) => e.key);
    setBusy(action);
    try {
      if (mode === 'plusieurs' && action === 'telecharger') {
        for (const [i, k] of ordered.entries()) { const r = await postPdf(body([k])); save(r.blob, r.name); if (i < ordered.length - 1) await new Promise((x) => setTimeout(x, 400)); }
        toast(`${ordered.length} fichier(s) PDF téléchargé(s).`);
      } else {
        const r = await postPdf(body(ordered));
        if (action === 'ouvrir') show(r);
        else { save(r.blob, r.name); toast('PDF téléchargé.'); }
      }
    } catch (e: any) { toast(e?.message ?? String(e), 'bad'); } finally { setBusy(null); }
  };

  if (cat.loading) return <Spinner />;
  if (cat.error) return <ErrorBox error={cat.error} onRetry={cat.reload} />;
  return (
    <>
      <PageHeader title="États PDF" subtitle="Cochez les états à éditer, choisissez la période, puis téléchargez un seul PDF ou un fichier par état. Le logo du club figure en en-tête de chaque document." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          {shop.some((k) => /^store_(ventes|achats)_detail$/.test(k)) && sf.data && <StoreCard keys={shop} initial={sp.get('store') ?? 'ventes'} filters={sf.data} season={season} busy={!!busy} onRun={runStore} />}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Button size="sm" onClick={() => setSel(list.map((e) => e.key))}>Tout cocher</Button>
            <Button size="sm" onClick={() => setSel([])}>Tout décocher</Button>
            <span className="text-ink-500">{valid.length} état(s) sélectionné(s) sur {list.length}</span>
          </div>
          {groups.map((g) => {
            const items = list.filter((e) => e.group === g); const n = items.filter((e) => valid.includes(e.key)).length;
            return (
              <Card key={g} title={<span>{g} <span className="ml-1 text-xs font-normal text-ink-500">{n}/{items.length}</span></span>}
                actions={<button className="text-xs text-brand-700 underline" onClick={() => setGroup(g, n < items.length)}>{n < items.length ? 'Tout cocher' : 'Tout décocher'}</button>} pad={false}>
                <ul className="divide-y divide-stone-100">{items.map((e) => (
                  <li key={e.key}><label className={cx('flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-stone-50', valid.includes(e.key) && 'bg-brand-50/40')}>
                    <input type="checkbox" className="mt-0.5 h-4 w-4" checked={valid.includes(e.key)} onChange={() => toggle(e.key)} />
                    <span><span className="block text-sm font-medium text-ink-900">{e.label}</span><span className="block text-xs text-ink-500">{e.description}</span></span>
                  </label></li>))}</ul>
              </Card>
            );
          })}
          {!list.length && <Card><p className="text-sm text-ink-500">Aucun état n’est disponible avec vos droits.</p></Card>}
        </div>
        <div className="space-y-4">
          <Card title="Période et filtres">
            <div className="space-y-3 text-sm">
              <Field label="Saison"><Select value={sid ?? ''} onChange={setSid} options={seasons.map((s: any) => ({ value: s.id, label: s.label }))} /></Field>
              <Field label="Période">
                <Select value={kind} onChange={setKind} options={[
                  { value: 'mois', label: `Mois : ${monthLabel(month)}` }, { value: 'trimestre', label: 'Trimestre du mois sélectionné' },
                  { value: 'saison_date', label: 'Saison à ce jour' }, { value: 'saison', label: 'Saison entière' }, { value: 'perso', label: 'Dates personnalisées' }]} />
              </Field>
              {kind === 'perso' ? <div className="grid grid-cols-2 gap-2">
                <Field label="Du"><input type="date" className={inputCls} value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></Field>
                <Field label="Au"><input type="date" className={inputCls} value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></Field>
              </div> : <p className="text-xs text-ink-500">Du {dfr(range.from)} au {dfr(range.to)} (le mois se change en haut de l’écran).</p>}
              {range.from && range.to && range.from > range.to && <p className="text-xs text-red-700">La date de début doit précéder la date de fin.</p>}
              <Field label="Département" help={me?.restricted ? 'Votre accès est limité à vos départements.' : 'Pour les états financiers.'}>
                <Select value={dep} onChange={setDep} placeholder={me?.restricted ? 'Tous mes départements' : 'Tout le club'} options={opts(deps)} /></Field>
              {can('sport.read') && <Field label="Équipe" help="Pour les matchs, les joueurs et les indicateurs sportifs."><Select value={team} onChange={setTeam} placeholder="Toutes" options={opts(teams)} /></Field>}
              {can('youth.read') && <Field label="Catégorie de jeunes" help="Pour les présences et l’école de loisirs."><Select value={ycat} onChange={setYcat} placeholder="Toutes" options={opts(ycats)} /></Field>}
              {shop.length > 0 && !!sf.data?.products.length && <div><ProductsField products={sf.data.products} value={prods} onChange={setProds} /><p className="mt-1 text-xs text-ink-500">Pour les états du Store qui portent sur des produits : stock, mouvements, ventes et détails par article.</p></div>}
            </div>
          </Card>
          <Card title="Téléchargement">
            <div className="space-y-3 text-sm">
              <label className="flex items-start gap-2"><input type="radio" className="mt-1" checked={mode === 'un'} onChange={() => setMode('un')} /><span><b>Un seul PDF</b><span className="block text-xs text-ink-500">Page de garde avec le sommaire, puis chaque état sur une nouvelle page.</span></span></label>
              <label className="flex items-start gap-2"><input type="radio" className="mt-1" checked={mode === 'plusieurs'} onChange={() => setMode('plusieurs')} /><span><b>Un fichier par état</b><span className="block text-xs text-ink-500">Chaque état téléchargé séparément (votre navigateur peut demander l’autorisation de télécharger plusieurs fichiers).</span></span></label>
              <div className="flex items-center gap-2 rounded-md bg-stone-50 p-2 text-xs text-ink-600">
                {logo ? <img src={logo} alt="" className="h-8 w-8 object-contain" /> : null}
                <span>{logo ? 'Le logo du club figurera en en-tête.' : 'Aucun logo enregistré : un administrateur peut l’ajouter dans Paramètres > Club.'}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" disabled={!ok || !!busy} onClick={() => run('telecharger')}>{busy === 'telecharger' ? 'Préparation…' : mode === 'un' ? 'Télécharger le PDF' : `Télécharger ${valid.length} PDF`}</Button>
                <Button disabled={!ok || !!busy} onClick={() => run('ouvrir')}>{busy === 'ouvrir' ? 'Préparation…' : 'Aperçu'}</Button>
              </div>
              {!valid.length && <p className="text-xs text-ink-500">Cochez au moins un état.</p>}
              <p className="text-xs text-ink-500">Chaque édition est inscrite au journal d’audit. Quand une valeur ne peut pas être calculée, le PDF indique « Données manquantes » au lieu d’un zéro.</p>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
