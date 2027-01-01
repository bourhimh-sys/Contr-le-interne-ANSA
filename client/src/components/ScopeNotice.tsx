// Bandeau affiché à un utilisateur limité à un ou plusieurs départements : ce qu'il voit, et pourquoi une liste peut être vide.
import { useApp } from '../lib/hooks';
import { useRef_ } from '../lib/refs';

export function ScopeNotice({ kind }: { kind: 'sport' | 'formation' }) {
  const { me } = useApp();
  const teams = useRef_('/teams'); const cats = useRef_('/youth-categories');
  if (!me?.restricted) return null;
  const deps = (me.departments ?? []).map((d) => d.name).join(', ');
  const list = kind === 'sport' ? teams : cats;
  const what = kind === 'sport' ? 'équipe' : 'catégorie de jeunes';
  return (
    <div className={`mb-3 rounded-md border px-3 py-2 text-sm ${list.length ? 'border-sky-200 bg-sky-50 text-sky-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
      {list.length
        ? <>Votre accès est limité à : <b>{deps}</b>. Vous voyez les données de : {list.map((x: any) => x.name).join(', ')}.</>
        : <>Votre accès est limité à : <b>{deps}</b>. Aucune {what} n’est rattachée à {(me.departments ?? []).length > 1 ? 'ces départements' : 'ce département'} : c’est pourquoi aucun {kind === 'sport' ? 'match, joueur ni feuille de match' : 'joueur ni séance'} n’apparaît. Demandez à l’administrateur d’élargir votre périmètre (Administration &gt; Utilisateurs) ou de rattacher l’{what} à votre département.</>}
    </div>
  );
}
