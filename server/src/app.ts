import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { authenticate, errorHandler, HttpError } from './lib/http.js';
import { scopeGuard } from './lib/scope.js';
import { core } from './routes/core.js';
import { finance } from './routes/finance.js';
import { pilotage } from './routes/pilotage.js';
import { activites } from './routes/activites.js';
import { reports } from './routes/reports.js';
import { imports } from './routes/imports.js';
import { matchsheets } from './routes/matchsheets.js';
import { archives } from './routes/archives.js';
import { deletion } from './routes/deletion.js';
import { school } from './routes/school.js';
import { etats } from './routes/etats.js';
import { risks } from './routes/risks.js';
import { store } from './routes/store.js';

import { createClubWithAdmin } from './lib/club.js';
import { setup } from './routes/setup.js';
export { createClubWithAdmin };

export function createApp() {
  const app = express();
  app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'https:'], styleSrc: ["'self'", "'unsafe-inline'"], scriptSrc: ["'self'"], connectSrc: ["'self'"], frameSrc: ["'self'", 'blob:'], objectSrc: ["'self'", 'blob:'] } },
    crossOriginEmbedderPolicy: false,
  }));
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  // Protection CSRF : les requêtes modifiantes doivent provenir de la même origine
  app.use('/api', (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (origin) {
      const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
      const host = `${req.protocol}://${req.headers.host}`;
      if (origin !== host && !allowed.includes(origin)) return next(new HttpError(403, 'Origine de la requête non autorisée.'));
    }
    next();
  });
  app.use('/api', authenticate, scopeGuard);

  app.use('/api', setup, core, finance, pilotage, activites, matchsheets, archives, deletion, school, store, etats, risks, reports, imports);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Ressource API introuvable.')));

  // Interface (build Vite)
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}
