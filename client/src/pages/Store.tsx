// Store : chargement des paramètres et aiguillage vers les quatre rubriques (et les outils avancés, hors menu).
import { ComponentType, lazy, Suspense } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useApp, useLoad } from '../lib/hooks';
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { ADVANCED, OLD_TABS, STORE_TABS } from './store/tabs';
import { StoreCtx, StoreMeta } from './store/shared';

const Setup = lazy(() => import('./store/Settings').then((m) => ({ default: m.Setup })));
const PAGES: Record<string, ComponentType> = {
  '': lazy(() => import('./store/simple/Home')), stock: lazy(() => import('./store/simple/Stock')), approvisionnements: lazy(() => import('./store/simple/Supplies')), ventes: lazy(() => import('./store/simple/Sales')), avance: lazy(() => import('./store/simple/Advanced')),
  // ancien module, hors menu
  'tableau-detaille': lazy(() => import('./store/Dashboard')), catalogue: lazy(() => import('./store/Catalogue')), 'stock-detail': lazy(() => import('./store/Stock')), mouvements: lazy(() => import('./store/Moves')), achats: lazy(() => import('./store/Purchases')), tailles: lazy(() => import('./store/Sizes')), historique: lazy(() => import('./store/History')), espaces: lazy(() => import('./store/Spaces')), transferts: lazy(() => import('./store/Transfers')), equipements: lazy(() => import('./store/Equipment')), 'ventes-detail': lazy(() => import('./store/Sales')), commandes: lazy(() => import('./store/Orders')),
  clients: lazy(() => import('./store/Customers')), retours: lazy(() => import('./store/Returns')), inventaires: lazy(() => import('./store/Inventories')), rentabilite: lazy(() => import('./store/Profit')), rapports: lazy(() => import('./store/Reports')), parametres: lazy(() => import('./store/Settings')),
};
export default function Store() {
  const { tab = '' } = useParams(); const { can } = useApp(); const d = useLoad<StoreMeta>(() => api.get('/store/meta'), []); const t = [...STORE_TABS, ADVANCED, ...OLD_TABS].find((x) => x.key === tab); const old = OLD_TABS.some((x) => x.key === tab); const Page = PAGES[tab];
  if (!t || !Page) return <Empty>Page introuvable.</Empty>; if (!t.any.some(can)) return <Empty>Vous n’avez pas accès à cette rubrique avec votre rôle.</Empty>; if (d.error && !d.data) return <ErrorBox error={d.error} onRetry={d.reload} />; if (!d.data) return <Spinner />;
  return <StoreCtx.Provider value={{ meta: d.data, reload: d.reload }}><PageHeader title={t.title} subtitle={d.data.initialized ? d.data.settings.store_name : 'Store officiel'} />{old && <p className="mb-3 text-sm"><Link className="text-brand-700 underline" to="/store/avance">Retour aux outils avancés</Link></p>}<Suspense fallback={<Spinner />}>{d.data.initialized ? <Page key={tab} /> : <Setup />}</Suspense></StoreCtx.Provider>;
}
