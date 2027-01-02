import { useEffect, useState } from 'react';
import { one } from './db';
import { flushAndReload } from './boot';
import { seedDemo, DEMO_NAME } from '../../../server/src/lib/demo';

// Bouton de chargement du club de démonstration (données fictives) sur l'écran de connexion.
export function LoginExtra() {
  const [hasDemo, setHasDemo] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { one('SELECT 1 FROM clubs WHERE is_demo AND name=$1', [DEMO_NAME]).then((r) => setHasDemo(!!r)).catch(() => setHasDemo(false)); }, []);
  if (hasDemo === null) return null;
  return (
    <div className="mt-5 border-t border-stone-200 pt-4 text-xs text-ink-600">
      {hasDemo ? (
        <p>Club de démonstration disponible : <b>finance@demo.club</b> (ou admin@, president@, dg@, sport@, formation@, administratif@, auditeur@, responsable_store@, magasinier@, vendeur@demo.club), mot de passe <b>Demo2026club</b>.</p>
      ) : (
        <>
          <p className="mb-2">Pour découvrir l'application, chargez un club de démonstration entièrement fictif (séparé de vos données, supprimable à tout moment).</p>
          <button type="button" disabled={busy} className="w-full rounded-md border border-stone-300 px-3 py-2 font-medium text-ink-700 hover:bg-stone-50 disabled:opacity-50"
            onClick={async () => { setBusy(true); try { await seedDemo('Demo2026club'); await flushAndReload(); } catch (e: any) { alert(e.message); setBusy(false); } }}>
            {busy ? 'Création des données fictives… (quelques secondes)' : 'Charger le club de démonstration'}
          </button>
        </>
      )}
    </div>
  );
}
