// États PDF au choix : catalogue (selon les droits) et génération d'un PDF regroupant les états cochés.
import { Router } from 'express';
import { z } from 'zod';
import { one, q } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError } from '../lib/http.js';
import { zDate, zId, opt } from '../lib/crud.js';
import { scopeOf } from '../lib/scope.js';
import { getSeason } from '../lib/kpi.js';
import { clubBrand, createPdf, dfrPdf } from '../lib/pdf.js';
import { availableEtats, assertEtats, type EtatParams } from '../lib/etats.js';

export const etats = Router();
const cid = (req: any) => req.user!.club_id as number;

etats.get('/etats', requirePerm('dashboard.read'), ah(async (req, res) => {
  res.json((await availableEtats(req)).map(({ key, group, label, description }) => ({ key, group, label, description })));
}));

/** Produits et fournisseurs proposés aux filtres des états du Store, produits supprimés compris s'ils ont une histoire. */
etats.get('/etats/store-filters', requirePerm('dashboard.read'), ah(async (req, res) => {
  const keys = (await availableEtats(req)).filter((e) => e.store).map((e) => e.key); if (!keys.length) return void res.json({ products: [], suppliers: [] });
  res.json({ products: await q(`SELECT p.id, p.name, p.sku, k.name category, p.deleted_at IS NOT NULL deleted FROM store_products p JOIN store_categories k ON k.id=p.category_id WHERE p.club_id=$1 AND (p.deleted_at IS NULL OR EXISTS (SELECT 1 FROM store_moves m WHERE m.product_id=p.id)) ORDER BY p.name`, [cid(req)]),
    suppliers: keys.some((k) => k.startsWith('store_achats')) ? await q('SELECT s.id, t.name FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1 ORDER BY t.name', [cid(req)]) : [] });
}));

const bodySchema = z.object({
  etats: z.array(z.string().regex(/^[a-z_]{2,30}$/)).min(1, 'Cochez au moins un état.').max(40),
  season_id: opt(zId), from: zDate, to: zDate,
  department_id: opt(zId), team_id: opt(zId), youth_category_id: opt(zId), product_ids: opt(z.array(zId).max(200)), supplier_id: opt(zId),
  cover: z.boolean().optional(),
});

etats.post('/etats/pdf', requirePerm('dashboard.read'), ah(async (req: any, res) => {
  const d = parse(bodySchema, req.body);
  if (d.from > d.to) throw new HttpError(400, 'La date de début doit précéder la date de fin.');
  const list = assertEtats(d.etats, await availableEtats(req));
  const clubId = cid(req);
  // Saison : celle choisie, sinon celle qui couvre la fin de période ; sans saison, seuls les états qui n'en dépendent pas sont produits
  let season: any = d.season_id ? await getSeason(clubId, d.season_id) : await one<any>('SELECT * FROM seasons WHERE club_id=$1 AND start_date<=$2 AND end_date>=$2 ORDER BY start_date DESC LIMIT 1', [clubId, d.to]);
  if (d.season_id && !season) throw new HttpError(400, 'Saison invalide.');
  if (!season) {
    const need = list.filter((e) => ['budget', 'kpi', 'ecole_synthese', 'ecole_inscrits'].includes(e.key));
    if (need.length) throw new HttpError(400, `Aucune saison ne couvre cette période : impossible de produire ${need.map((e) => `« ${e.label} »`).join(', ')}. Créez la saison dans Paramètres.`);
    season = { id: null, label: 'non définie', start_date: d.from, end_date: d.to };
  }
  const scope = await scopeOf(req);
  // Périmètre : un utilisateur limité ne peut demander qu'un département, une équipe ou une catégorie qui lui est ouvert
  if (scope && d.department_id && !scope.deps.includes(d.department_id)) throw new HttpError(403, 'Ce département ne vous est pas ouvert.');
  if (scope && d.team_id && !scope.teams.includes(d.team_id)) throw new HttpError(403, 'Cette équipe ne relève pas de votre département.');
  if (scope && d.youth_category_id && !scope.cats.includes(d.youth_category_id)) throw new HttpError(403, 'Cette catégorie ne relève pas de votre département.');
  const own = async (table: string, id: number | null | undefined) => { if (id && !(await one(`SELECT 1 FROM ${table} WHERE id=$1 AND club_id=$2`, [id, clubId]))) throw new HttpError(400, 'Filtre invalide.'); };
  await own('departments', d.department_id); await own('teams', d.team_id); await own('youth_categories', d.youth_category_id);
  const depName = d.department_id ? (await one<any>('SELECT name FROM departments WHERE id=$1', [d.department_id]))?.name ?? null
    : scope ? (await one<any>(`SELECT string_agg(name, ', ' ORDER BY name) n FROM departments WHERE id = ANY($1::int[])`, [scope.deps]))?.n ?? null : null;
  // choix du Store : produits et fournisseur du club uniquement
  const ids = [...new Set(d.product_ids ?? [])]; const products = ids.length ? await q<{ id: number; name: string }>('SELECT id, name FROM store_products WHERE club_id=$1 AND id = ANY($2::int[]) ORDER BY name', [clubId, ids]) : []; if (products.length !== ids.length) throw new HttpError(400, 'Produit invalide.');
  const supplier = d.supplier_id ? (await one<{ id: number; name: string }>('SELECT s.id, t.name FROM store_suppliers s JOIN third_parties t ON t.id=s.third_party_id WHERE s.club_id=$1 AND s.id=$2', [clubId, d.supplier_id])) ?? null : null; if (d.supplier_id && !supplier) throw new HttpError(400, 'Fournisseur invalide.');
  const p: EtatParams = { req, clubId, from: d.from, to: d.to, season, departmentId: d.department_id ?? null, departmentName: depName, teamId: d.team_id ?? null, youthCategoryId: d.youth_category_id ?? null, scope, products, supplier };

  const brand = await clubBrand(clubId);
  const single = list.length === 1;
  const title = single ? list[0].label : 'États de gestion';
  const pdf = createPdf({ brand, title, subtitle: `Du ${dfrPdf(d.from)} au ${dfrPdf(d.to)}${season.id ? ` · saison ${season.label}` : ''}${depName ? ` · ${depName}` : ''}`, author: req.user.full_name, footer: title });
  if (!single && d.cover !== false) {
    pdf.section('Contenu du document');
    pdf.table([{ h: 'N°', w: 0.4 }, { h: 'État', w: 2.2 }, { h: 'Contenu', w: 4 }], list.map((e, i) => [i + 1, e.label, e.description]), { fs: 8 });
    const filters = [d.team_id ? `équipe n° ${d.team_id}` : '', d.youth_category_id ? `catégorie n° ${d.youth_category_id}` : ''].filter(Boolean);
    if (filters.length) pdf.note(`Filtres : ${filters.join(', ')}.`);
    pdf.note('Les montants sont ceux enregistrés dans l’application à la date d’édition. Lorsqu’une valeur ne peut pas être calculée, la mention « Données manquantes » remplace le chiffre ; elle n’est jamais remplacée par zéro.');
  }
  for (const [i, e] of list.entries()) {
    pdf.setCurrent(e.label);
    if (i > 0 || (!single && d.cover !== false)) pdf.newPage();
    await e.render(pdf, p);
  }
  const buf = await pdf.finish();
  await audit(req, 'export', 'etats_pdf', null, null, { etats: list.map((e) => e.key), du: d.from, au: d.to, saison: season.label, departement: depName, equipe: d.team_id ?? null, categorie: d.youth_category_id ?? null, ...(products.length ? { produits: products.map((x) => x.name) } : {}), ...(supplier ? { fournisseur: supplier.name } : {}) });
  const name = `${single ? list[0].key.replace(/_/g, '-') : 'etats'}-${d.from}-au-${d.to}.pdf`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.end(buf);
}));
