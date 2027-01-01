import React, { lazy, Suspense } from 'react';
import { BrowserRouter, HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AppProvider, ToastProvider, useApp } from './lib/hooks';
import { ConfirmProvider, Spinner, Empty } from './components/ui';
import { Layout } from './components/Layout';
import { Login, Account } from './pages/Auth';
import { standalone } from './lib/standalone';
import { OFFICIAL_LOGO_URL } from './lib/logo';

// Icône de l'onglet : logo officiel du club
if (typeof document !== 'undefined') {
  let l = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
  l.type = 'image/jpeg'; l.href = OFFICIAL_LOGO_URL;
}

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Budget = lazy(() => import('./pages/Budget'));
const Revenues = lazy(() => import('./pages/Revenues'));
const Expenses = lazy(() => import('./pages/Expenses'));
const Treasury = lazy(() => import('./pages/Treasury'));
const Contracts = lazy(() => import('./pages/Contracts'));
const Kpis = lazy(() => import('./pages/Kpis'));
const Alerts = lazy(() => import('./pages/Alerts'));
const Sport = lazy(() => import('./pages/Sport'));
const MatchImports = lazy(() => import('./pages/MatchImports'));
const Archives = lazy(() => import('./pages/Archives'));
const Youth = lazy(() => import('./pages/Youth'));
const School = lazy(() => import('./pages/School'));
const Etats = lazy(() => import('./pages/Etats'));
const Governance = lazy(() => import('./pages/Governance'));
const Reports = lazy(() => import('./pages/Reports'));
const Imports = lazy(() => import('./pages/Imports'));
const Settings = lazy(() => import('./pages/Settings'));
const Users = lazy(() => import('./pages/Users'));
const Audit = lazy(() => import('./pages/Audit'));
const Corbeille = lazy(() => import('./pages/Corbeille'));
const Risks = lazy(() => import('./pages/Risks'));
const Store = lazy(() => import('./pages/Store'));

function Guard({ perm, children }: { perm: string; children: React.ReactNode }) {
  const { can } = useApp();
  return can(perm) ? <>{children}</> : <Empty>Vous n'avez pas accès à ce module avec votre rôle.</Empty>;
}

// Accueil : les rôles de l'école de loisirs (éducateur, équipements, responsable) arrivent directement sur l'école, ceux du Store sur le Store.
function Home() {
  const { can, me } = useApp();
  if (can('school.read') && (!can('dashboard.read') || ['educateur', 'equipements', 'responsable_ecole'].includes(me?.user.role ?? ''))) return <Navigate to="/ecole" replace />;
  if (can('store.read') && !can('dashboard.read')) return <Navigate to="/store" replace />;
  return <Guard perm="dashboard.read"><Dashboard /></Guard>;
}

function Root() {
  const { me } = useApp();
  if (!me) return <Login />;
  return (
    <Layout>
      <Suspense fallback={<Spinner />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/budget" element={<Guard perm="finance.read"><Budget /></Guard>} />
          <Route path="/recettes" element={<Guard perm="finance.read"><Revenues /></Guard>} />
          <Route path="/depenses" element={<Guard perm="finance.read"><Expenses /></Guard>} />
          <Route path="/tresorerie" element={<Guard perm="finance.read"><Treasury /></Guard>} />
          <Route path="/contrats" element={<Guard perm="contracts.read"><Contracts /></Guard>} />
          <Route path="/kpi" element={<Guard perm="kpi.read"><Kpis /></Guard>} />
          <Route path="/alertes" element={<Guard perm="alerts.read"><Alerts /></Guard>} />
          <Route path="/sport" element={<Guard perm="sport.read"><Sport /></Guard>} />
          <Route path="/sport/feuilles" element={<Guard perm="sport.read"><MatchImports /></Guard>} />
          <Route path="/sport/feuilles/:id" element={<Guard perm="sport.read"><MatchImports /></Guard>} />
          <Route path="/archives" element={<Guard perm="archives.read"><Archives /></Guard>} />
          <Route path="/archives/:id" element={<Guard perm="archives.read"><Archives /></Guard>} />
          <Route path="/risques" element={<Navigate to="/risques/tableau-de-bord" replace />} />
          <Route path="/risques/:tab" element={<Guard perm="risk.read"><Risks /></Guard>} />
          <Route path="/etats" element={<Guard perm="dashboard.read"><Etats /></Guard>} />
          <Route path="/store" element={<Guard perm="store.read"><Store /></Guard>} />
          <Route path="/store/:tab" element={<Guard perm="store.read"><Store /></Guard>} />
          <Route path="/ecole" element={<Guard perm="school.read"><School /></Guard>} />
          <Route path="/formation" element={<Guard perm="youth.read"><Youth /></Guard>} />
          <Route path="/gouvernance" element={<Guard perm="governance.read"><Governance /></Guard>} />
          <Route path="/rapports" element={<Guard perm="reports.read"><Reports /></Guard>} />
          <Route path="/import" element={<Guard perm="import.run"><Imports /></Guard>} />
          <Route path="/parametres" element={<Settings />} />
          <Route path="/utilisateurs" element={<Guard perm="users.manage"><Users /></Guard>} />
          <Route path="/audit" element={<Guard perm="audit.read"><Audit /></Guard>} />
          <Route path="/corbeille" element={<Guard perm="dashboard.read"><Corbeille /></Guard>} />
          <Route path="/compte" element={<Account />} />
          {standalone.BackupPage && <Route path="/sauvegarde" element={<standalone.BackupPage />} />}
          <Route path="*" element={<Empty>Page introuvable.</Empty>} />
        </Routes>
      </Suspense>
    </Layout>
  );
}


export function AppRoot({ router = 'browser' }: { router?: 'browser' | 'hash' }) {
  const R = router === 'hash' ? HashRouter : BrowserRouter;
  return (
    <R>
      <ToastProvider><ConfirmProvider><AppProvider><Root /></AppProvider></ConfirmProvider></ToastProvider>
    </R>
  );
}
