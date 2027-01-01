// Point d'entrée de la version HTML autonome.
import './polyfills';
import '../index.css';

const root = document.getElementById('root')!;
const say = (t: string) => { root.innerHTML = `<div style="display:flex;height:100vh;align-items:center;justify-content:center;flex-direction:column;gap:12px;font:14px system-ui;color:#4b544f"><div style="width:28px;height:28px;border:3px solid #d5e8dd;border-top-color:#226343;border-radius:50%;animation:s 1s linear infinite"></div><div>${t}</div><style>@keyframes s{to{transform:rotate(360deg)}}</style></div>`; };

(async () => {
  try {
    if (typeof DecompressionStream === 'undefined' || typeof WebAssembly === 'undefined') throw new Error('Navigateur trop ancien : utilisez une version récente de Chrome, Edge, Firefox ou Safari.');
    const boot = await import('./boot');
    await boot.startEngine(say);
    const db = await import('./db');
    (window as any).__cdg = { engine: db.engine, status: boot.status };
    const { installBridge } = await import('./api');
    installBridge();
    const { standalone } = await import('../lib/standalone');
    const { BackupPage } = await import('./Backup');
    const { LoginExtra } = await import('./LoginExtra');
    Object.assign(standalone, { enabled: true, BackupPage, LoginExtra });
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { AppRoot } = await import('../AppRoot');
    root.innerHTML = '';
    createRoot(root).render(React.createElement(AppRoot, { router: 'hash' }));
  } catch (e: any) {
    console.error(e);
    root.innerHTML = `<div style="max-width:560px;margin:15vh auto;font:14px system-ui;color:#7f1d1d;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:16px"><b>Impossible de démarrer l'application.</b><br>${String(e?.message ?? e)}</div>`;
  }
})();
