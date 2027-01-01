// Store : éléments communs aux routes — droits, transaction, clés anti-doublon, alertes, lecture des filtres.
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/index.js';
import { ah, HttpError, parse, userCan } from './http.js';
import { opt, zDate, zId, zText } from './crud.js';
import type { Permission } from './permissions.js';
import { openStore, settingsOf, type Ctx } from './store.js';
import { refreshStoreAlerts } from './store-alerts.js';
import { periodOf, type Filter, type StockScope } from './store-stats.js';
import { DEST_KEYS } from './store-core.js';

/** Au moins un des droits cités. */
export const requireAny = (...perms: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Authentification requise.'));
  next(perms.some((p) => req.user!.perms.includes(p)) ? undefined : new HttpError(403, 'Accès refusé : vos droits ne permettent pas cette opération.'));
};
/** Coûts d'achat, marges et valeur du stock : achats et finances du Store uniquement. */
export const seesCosts = (req: any) => userCan(req, 'store.finance.read') || userCan(req, 'store.purchase');
/** Un vendeur ne voit que ses propres ventes ; l'encadrement et les finances les voient toutes. */
export const seesAllSales = (req: any) => userCan(req, 'store.manage') || userCan(req, 'store.finance.read') || userCan(req, 'store.validate');

const lastRefresh = new Map<number, number>();
/** Recalcule les alertes après une opération validée. Un incident ici ne remet jamais en cause l'opération, déjà enregistrée. */
export async function refreshAlerts(clubId: number, userId: number | null, maxAgeMs = 0) {
  if (maxAgeMs && Date.now() - (lastRefresh.get(clubId) ?? 0) < maxAgeMs) return;
  try { await refreshStoreAlerts(clubId, userId); lastRefresh.set(clubId, Date.now()); } catch (e) { console.error('Alertes du Store non actualisées :', e); }
}

/**
 * Écriture du Store : données contrôlées, puis TOUT dans une seule transaction (verrou du Store, stock, finances, journal d'audit).
 * La réponse est lue dans cette même transaction. `stock` : l'opération peut modifier une alerte de stock ou de commande.
 */
export function action<T>(schema: z.ZodType<T> | null, fn: (x: Ctx, d: T, req: any) => Promise<any>, o: { status?: number; stock?: boolean } = {}): RequestHandler {
  return ah(async (req, res) => {
    const d = (schema ? parse(schema as any, req.body ?? {}) : undefined) as T;
    const out = await tx(async (c) => fn(await openStore(req, c), d, req));
    if (o.stock) await refreshAlerts(req.user!.club_id, req.user!.id);
    res.status(o.status ?? 200).json(out ?? { ok: true });
  });
}
export const settings = (req: any) => settingsOf(pool, req.user.club_id);

// ------------------------------------------------------------ Schémas communs
/** Clé générée par l'écran pour chaque nouvelle saisie : un double-clic ou un renvoi ne crée qu'une seule opération. */
export const zRef = opt(z.string().regex(/^[\w-]{8,64}$/));
export const zQty = z.number().int().min(1, 'Quantité : 1 au minimum').max(100000);
export const zMoney = z.number().int('Montant en centimes entier').min(0, 'Montant négatif interdit').max(1e12);
export const zPrice = zMoney.min(1, 'Montant supérieur à zéro attendu');
export const zReason = zText(500).min(5, 'Motif obligatoire (5 caractères minimum)');
export const zNote = opt(zText(500));
export const zSpace = z.enum(['premiere', 'ecole', 'jeunes', 'store']);
/** Espace demandé : l'un des quatre, `equipements` (les trois espaces sportifs) ou `tous` (stock consolidé du club). */
export const scopeParam = (req: any): StockScope | undefined => { const s = String(req.query.scope ?? req.query.space ?? ''); return ([...DEST_KEYS, 'equipements', 'tous'] as string[]).includes(s) ? (s as StockScope) : undefined; };
export const withReason = z.object({ reason: zReason });
export const withNote = z.object({ note: zNote });

// ------------------------------------------------------------ Filtres des listes et des tableaux
const int = (v: any) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : undefined; };
const date = (v: any) => (typeof v === 'string' && zDate.safeParse(v).success ? v : undefined);
const text = (v: any) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
export const qs = { int, date, text };
export const page = (req: any, max = 200) => ({ limit: Math.min(max, int(req.query.limit) ?? 50), offset: Math.max(0, Number(req.query.offset) || 0) });
export function filterOf(req: any): { period: ReturnType<typeof periodOf>; filter: Filter & { from: string; to: string } } {
  const period = periodOf(text(req.query.period), date(req.query.from), date(req.query.to));
  return { period, filter: { clubId: req.user.club_id, from: period.from, to: period.to, productId: int(req.query.product), categoryId: int(req.query.category), sellerId: int(req.query.seller), supplierId: int(req.query.supplier), space: scopeParam(req) } };
}
export { opt, zDate, zId, zText };
