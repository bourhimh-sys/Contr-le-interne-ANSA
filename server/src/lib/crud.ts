import { Router } from 'express';
import { z, ZodObject } from 'zod';
import { q, one } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError } from './http.js';
import type { Permission } from './permissions.js';

export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ');
export const zCents = z.number().int('Montant en centimes entier').min(0, 'Montant négatif interdit');
export const zId = z.number().int().positive();
export const zText = (max = 500) => z.string().trim().max(max);
export const opt = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional();

interface CrudOpts {
  path: string;
  table: string;
  read: Permission;
  write: Permission;
  schema: ZodObject<any>;
  order?: string;
  select?: string;          // SELECT personnalisé (alias de la table : t)
  filters?: string[];       // colonnes filtrables via query string
  noDelete?: boolean;
  /** limitation par département : condition ajoutée à la liste, contrôle d'une ligne (avant et après modification) */
  scopeList?: (req: any, params: any[]) => Promise<string>;
  scopeRow?: (req: any, row: any) => Promise<void>;
}

export function crud(r: Router, o: CrudOpts) {
  const sel = o.select ?? `SELECT t.* FROM ${o.table} t`;
  r.get(o.path, requirePerm(o.read), ah(async (req, res) => {
    const params: any[] = [req.user!.club_id];
    let where = 't.club_id=$1';
    for (const f of o.filters ?? []) {
      const v = req.query[f];
      if (v !== undefined && v !== '') { params.push(v); where += ` AND t.${f}=$${params.length}`; }
    }
    if (o.scopeList) where += await o.scopeList(req, params);
    res.json(await q(`${sel} WHERE ${where} ORDER BY ${o.order ?? 't.id DESC'}`, params));
  }));
  r.post(o.path, requirePerm(o.write), ah(async (req, res) => {
    const data = parse(o.schema, req.body) as Record<string, any>;
    if (o.scopeRow) await o.scopeRow(req, data);
    const keys = Object.keys(data);
    const row = await one(`INSERT INTO ${o.table}(club_id${keys.map((k) => ',' + k).join('')}) VALUES ($1${keys.map((_, i) => `,$${i + 2}`).join('')}) RETURNING *`,
      [req.user!.club_id, ...keys.map((k) => jsonify(data[k]))]);
    await audit(req, 'create', o.table, (row as any).id, null, row);
    res.status(201).json(row);
  }));
  r.put(`${o.path}/:id`, requirePerm(o.write), ah(async (req, res) => {
    const before = await one(`SELECT * FROM ${o.table} WHERE id=$1 AND club_id=$2`, [req.params.id, req.user!.club_id]);
    if (!before) throw new HttpError(404, 'Élément introuvable.');
    const data = parse(o.schema.partial(), req.body) as Record<string, any>;
    if (o.scopeRow) { await o.scopeRow(req, before); await o.scopeRow(req, { ...before, ...data }); }
    const keys = Object.keys(data);
    if (!keys.length) return res.json(before);
    const row = await one(`UPDATE ${o.table} SET ${keys.map((k, i) => `${k}=$${i + 3}`).join(',')} WHERE id=$1 AND club_id=$2 RETURNING *`,
      [req.params.id, req.user!.club_id, ...keys.map((k) => jsonify(data[k]))]);
    await audit(req, 'update', o.table, req.params.id, before, row);
    res.json(row);
  }));
  if (!o.noDelete) r.delete(`${o.path}/:id`, requirePerm(o.write), ah(async (req, res) => {
    if (o.scopeRow) { const b = await one(`SELECT * FROM ${o.table} WHERE id=$1 AND club_id=$2`, [req.params.id, req.user!.club_id]); if (b) await o.scopeRow(req, b); }
    const before = await one(`DELETE FROM ${o.table} WHERE id=$1 AND club_id=$2 RETURNING *`, [req.params.id, req.user!.club_id]);
    if (!before) throw new HttpError(404, 'Élément introuvable.');
    await audit(req, 'delete', o.table, req.params.id, before, null);
    res.json({ ok: true });
  }));
}

function jsonify(v: any) { return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; }
