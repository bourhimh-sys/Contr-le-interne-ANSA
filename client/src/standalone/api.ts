// Pont entre l'interface et l'API exécutée localement : interception de fetch('/api/...') et des liens de téléchargement.
import { Buffer } from 'buffer';
import { Router } from './shims/express';
import { authenticate, errorHandler, ah, HttpError, requirePerm, audit } from '../../../server/src/lib/http';
import { scopeGuard } from '../../../server/src/lib/scope';
import { setup } from '../../../server/src/routes/setup';
import { core } from '../../../server/src/routes/core';
import { finance } from '../../../server/src/routes/finance';
import { pilotage } from '../../../server/src/routes/pilotage';
import { activites } from '../../../server/src/routes/activites';
import { reports } from '../../../server/src/routes/reports';
import { imports } from '../../../server/src/routes/imports';
import { matchsheets } from '../../../server/src/routes/matchsheets';
import { archives } from '../../../server/src/routes/archives';
import { deletion } from '../../../server/src/routes/deletion';
import { school } from '../../../server/src/routes/school';
import { etats } from '../../../server/src/routes/etats';
import { risks } from '../../../server/src/routes/risks';
import { store } from '../../../server/src/routes/store';
import './platform';
import { one, q } from './db';
import { saveSnapshot } from './boot';
import crypto from './shims/crypto';

const SESSION_KEY = 'cdg.local.session';
let sessionToken: string | null = (() => { try { return localStorage.getItem(SESSION_KEY); } catch { return null; } })();
const saveToken = (t: string | null) => { sessionToken = t; try { t ? localStorage.setItem(SESSION_KEY, t) : localStorage.removeItem(SESSION_KEY); } catch { /* stockage indisponible */ } };

// Pièces justificatives : stockées dans la base locale (table attachment_blobs)
const attachments = Router();
const ALLOWED = new Set(['application/pdf', 'image/jpeg', 'image/png', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv']);
attachments.post('/attachments', requirePerm('dashboard.read'), ah(async (req: any, res: any) => {
  const f = req.__files?.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  if (!ALLOWED.has(f.mimetype)) throw new HttpError(400, 'Type de fichier non autorisé (PDF, JPEG, PNG, XLSX, CSV).');
  if (f.size > 10 * 1024 * 1024) throw new HttpError(400, 'Fichier trop volumineux (10 Mo maximum).');
  const name = crypto.randomUUID();
  const sha = crypto.createHash('sha256').update(f.buffer).digest('hex');
  await q('INSERT INTO attachment_blobs(storage_name,data) VALUES ($1,$2)', [name, new Uint8Array(f.buffer)]);
  const row = await one<any>('INSERT INTO attachments(club_id,filename,mime,size,storage_name,sha256,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,filename,mime,size,sha256,uploaded_at',
    [req.user.club_id, String(f.originalname).slice(0, 200), f.mimetype, f.size, name, sha, req.user.id]);
  await audit(req, 'create', 'attachments', row.id, null, row);
  res.status(201).json(row);
}));
attachments.get('/attachments/:id', requirePerm('dashboard.read'), ah(async (req: any, res: any) => {
  const a = await one<any>('SELECT a.*, b.data FROM attachments a JOIN attachment_blobs b ON b.storage_name=a.storage_name WHERE a.id=$1 AND a.club_id=$2', [req.params.id, req.user.club_id]);
  if (!a) throw new HttpError(404, 'Pièce introuvable.');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(a.filename)}"`);
  res.end(Buffer.from(a.data));
}));

const app = Router();
app.use(authenticate, scopeGuard);
app.use(setup, attachments, core, finance, pilotage, activites, matchsheets, archives, deletion, school, store, etats, risks, reports, imports);

interface LocalResponse { status: number; headers: Record<string, string>; body: Uint8Array | string | null }

export async function dispatch(method: string, url: string, body: any): Promise<LocalResponse> {
  const u = new URL(url, 'http://local');
  const path = u.pathname.replace(/^\/api/, '') || '/';
  const query: Record<string, string> = {}; u.searchParams.forEach((v, k) => (query[k] = v));
  const req: any = { method, path, url: path + u.search, query, params: {}, headers: { host: 'local' }, protocol: 'http', ip: '127.0.0.1', body: {}, cookies: sessionToken ? { cdg_session: sessionToken } : {} };
  if (body instanceof FormData) {
    const files: Record<string, any> = {};
    for (const [k, v] of body.entries()) {
      if (v instanceof File) { const buf = Buffer.from(await v.arrayBuffer()); files[k] = { buffer: buf, originalname: v.name, mimetype: v.type || 'application/octet-stream', size: v.size }; }
      else req.body[k] = v;
    }
    req.__files = files;
  } else if (typeof body === 'string' && body) req.body = JSON.parse(body);

  const result = await new Promise<LocalResponse>((resolve) => {
    const headers: Record<string, string> = {};
    const res: any = {
      finished: false, statusCode: 200,
      status(c: number) { this.statusCode = c; return this; },
      setHeader(k: string, v: string) { headers[k.toLowerCase()] = String(v); return this; },
      cookie(name: string, value: string) { if (name === 'cdg_session') saveToken(value); return this; },
      clearCookie(name: string) { if (name === 'cdg_session') saveToken(null); return this; },
      json(o: any) { headers['content-type'] = 'application/json'; return this.end(JSON.stringify(o)); },
      send(b: any) { return this.end(b); },
      end(b?: any) {
        if (this.finished) return this; this.finished = true;
        resolve({ status: this.statusCode, headers, body: b == null ? null : typeof b === 'string' ? b : new Uint8Array(b) });
        return this;
      },
    };
    const done = (err?: any) => {
      if (res.finished) return;
      if (err) return errorHandler(err, req, res, () => {});
      res.status(404).json({ error: 'Ressource API introuvable.' });
    };
    app.handle(req, res, done);
  });
  // Toute écriture est confirmée sur le stockage du navigateur avant de répondre à l'interface
  if (method !== 'GET' && result.status < 400) await saveSnapshot();
  return result;
}

export function installBridge() {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api')) return realFetch(input, init);
    const r = await dispatch((init.method || 'GET').toUpperCase(), url, init.body);
    return new Response(r.body as any, { status: r.status, headers: r.headers });
  };
  // Téléchargements (exports PDF/Excel/CSV, modèles, pièces) : les liens /api/... sont servis localement
  document.addEventListener('click', async (e) => {
    const a = (e.target as HTMLElement)?.closest?.('a') as HTMLAnchorElement | null;
    const href = a?.getAttribute('href');
    if (!a || !href || !href.startsWith('/api/')) return;
    e.preventDefault();
    const r = await dispatch('GET', href, null);
    if (r.status >= 400) {
      let msg = `Erreur ${r.status}`; try { msg = JSON.parse(typeof r.body === 'string' ? r.body : new TextDecoder().decode(r.body as Uint8Array)).error; } catch { /* message brut */ }
      alert(msg); return;
    }
    const cd = r.headers['content-disposition'] || '';
    const name = decodeURIComponent(cd.match(/filename="([^"]+)"/)?.[1] || 'export');
    const blob = new Blob([r.body as any], { type: r.headers['content-type'] || 'application/octet-stream' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = name; document.body.appendChild(link); link.click();
    setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 2000);
  }, true);
}
