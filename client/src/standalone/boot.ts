// Démarrage du moteur PostgreSQL local (PGlite) à partir des ressources embarquées dans le fichier HTML.
//
// Persistance : la base tourne en mémoire (rapide) ; après chaque modification, un instantané complet
// du répertoire de données est enregistré dans IndexedDB, et l'interface ne reçoit la confirmation
// qu'une fois cet enregistrement terminé. Au démarrage, le dernier instantané est rechargé.
import { PGlite } from '@electric-sql/pglite';
import wasmB64 from './gen/pglite.wasm.gz.b64?raw';
import dataB64 from './gen/pglite.data.gz.b64?raw';
import initdbB64 from './gen/initdb.wasm.gz.b64?raw';
import { setEngine, migrate, ENGINE_PARSERS, engine, pendingMigrations } from './db';

const META_DB = 'club-cdg-local';

async function gunzip(b64: string): Promise<ArrayBuffer> {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

// --------------------------------------------------------------- Stockage clé/valeur (IndexedDB)
function kv<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(META_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      let result: any;
      const tx = db.transaction('kv', mode);
      const r = fn(tx.objectStore('kv'));
      if (r) r.onsuccess = () => (result = r.result);
      tx.oncomplete = () => { db.close(); resolve(result as T); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
const kvGet = <T>(k: string) => kv<T | undefined>('readonly', (s) => s.get(k));
const kvPut = (k: string, v: any) => kv<void>('readwrite', (s) => s.put(v, k));
const kvDel = (k: string) => kv<void>('readwrite', (s) => s.delete(k));

export const status = { persistent: false, restored: false, restoreFailed: false, error: null as string | null, savedAt: null as Date | null, otherTab: false, preUpgrade: null as null | { at: string; migrations: string[] } };

// --------------------------------------------------------------- Enregistrement des instantanés (sérialisé)
let saving: Promise<void> | null = null;
let again = false;
async function doSave() {
  const blob = await engine().dumpDataDir('none');
  await kvPut('snapshot', blob);
  status.savedAt = new Date();
}
/** Enregistre l'état courant de la base ; les demandes rapprochées sont regroupées. */
export async function saveSnapshot(): Promise<void> {
  if (!status.persistent) return;
  if (saving) { again = true; return saving; }
  saving = (async () => {
    try { do { again = false; await doSave(); } while (again); }
    finally { saving = null; }
  })();
  return saving;
}

// --------------------------------------------------------------- Démarrage
export async function startEngine(onStep: (s: string) => void) {
  // Un seul onglet à la fois : deux onglets travailleraient sur deux copies et s'écraseraient.
  if ((navigator as any).locks?.request) {
    const got = await new Promise<boolean>((resolve) => {
      (navigator as any).locks.request('club-cdg-session', { ifAvailable: true }, (lock: any) => {
        if (!lock) { resolve(false); return; }
        resolve(true);
        return new Promise(() => {}); // verrou conservé tant que la page est ouverte
      });
    });
    if (!got) { status.otherTab = true; throw new Error("L'application est déjà ouverte dans un autre onglet ou une autre fenêtre de ce navigateur. Fermez cet onglet et utilisez l'autre, pour éviter que deux copies des données ne s'écrasent."); }
  }

  onStep('Préparation du moteur de base de données…');
  const [w, d, i] = await Promise.all([gunzip(wasmB64), gunzip(dataB64), gunzip(initdbB64)]);
  const [pgliteWasmModule, initdbWasmModule] = await Promise.all([WebAssembly.compile(w), WebAssembly.compile(i)]);
  const base = { pgliteWasmModule, initdbWasmModule, fsBundle: new Blob([d]), parsers: ENGINE_PARSERS as any };

  let snapshot: Blob | undefined;
  try { snapshot = await kvGet<Blob>('snapshot'); status.persistent = true; }
  catch (e: any) { status.error = e?.message ?? String(e); }

  onStep(snapshot ? 'Chargement de vos données…' : 'Création de la base locale…');
  let pg: PGlite;
  try {
    pg = await PGlite.create({ ...base, ...(snapshot ? { loadDataDir: snapshot } : {}) });
    if (snapshot && (await kvGet('restorePending'))) { status.restored = true; await kvDel('restorePending'); await kvDel('previous'); }
  } catch (e) {
    // Instantané illisible (ex. fichier de restauration invalide) : retour à la version précédente
    const previous = await kvGet<Blob>('previous').catch(() => undefined);
    if (!previous) throw e;
    pg = await PGlite.create({ ...base, loadDataDir: previous });
    await kvPut('snapshot', previous); await kvDel('previous'); await kvDel('restorePending');
    status.restoreFailed = true;
  }
  await pg.exec("SET TIME ZONE 'Africa/Casablanca'");
  setEngine(pg);
  // Mise à jour de l'application : la base actuelle est sauvegardée telle quelle avant toute modification du schéma
  if (snapshot) {
    const pending = await pendingMigrations();
    if (pending.length) {
      try { await kvPut('preUpgrade', snapshot); await kvPut('preUpgradeInfo', { at: new Date().toISOString(), migrations: pending }); status.preUpgrade = { at: new Date().toISOString(), migrations: pending }; }
      catch (e: any) { throw new Error(`Sauvegarde préalable à la mise à jour impossible (${e?.message ?? e}) : la mise à jour du schéma est annulée pour protéger vos données.`); }
    }
  }
  onStep('Mise à jour du schéma…');
  await migrate();
  if (!snapshot) await saveSnapshot();
}

/** Enregistre puis recharge la page. */
export async function flushAndReload() { await saveSnapshot(); location.reload(); }

/** Sauvegarde téléchargeable (archive compressée du répertoire de données PostgreSQL). */
export async function exportBackup(): Promise<Blob> { return engine().dumpDataDir('gzip'); }
/** Copie des données conservée automatiquement avant la dernière mise à jour du schéma. */
export async function preUpgradeBackup(): Promise<{ blob: Blob; info: any } | null> {
  const blob = await kvGet<Blob>('preUpgrade').catch(() => undefined); if (!blob) return null;
  return { blob, info: await kvGet<any>('preUpgradeInfo').catch(() => null) };
}

/** Restauration : appliquée au prochain démarrage ; la version actuelle est conservée en cas d'échec. */
export async function scheduleRestore(file: Blob) {
  await saveSnapshot();
  const current = await kvGet<Blob>('snapshot');
  if (current) await kvPut('previous', current);
  await kvPut('snapshot', file);
  await kvPut('restorePending', true);
  try { localStorage.removeItem('cdg.local.session'); } catch { /* */ }
}

export async function resetAll() {
  await kvDel('snapshot'); await kvDel('previous'); await kvDel('restorePending');
  status.persistent = false; // empêche un nouvel enregistrement avant le rechargement
  try { localStorage.removeItem('cdg.local.session'); } catch { /* */ }
}
