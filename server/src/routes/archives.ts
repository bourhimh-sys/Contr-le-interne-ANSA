// =====================================================================
// Archives et comptes rendus : import (PDF texte ou scanné, DOCX, TXT), analyse à règles, validation humaine,
// suivi des décisions dans le temps, recherche sourcée, liens confirmés vers finances / KPI / plans d'action,
// tableau de bord des décisions. Confidentialité appliquée côté serveur à chaque requête, accès journalisés.
// Aucune écriture comptable n'est jamais créée à partir d'un compte rendu.
// =====================================================================
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { q, one, tx } from '../db/index.js';
import { ah, parse, requirePerm, audit, HttpError, userCan } from '../lib/http.js';
import { zDate, zId, opt, zText } from '../lib/crud.js';
import { levelsFor, CONFIDENTIALITY_LABELS, ROLE_LABELS, type Role } from '../lib/permissions.js';
import { readPdf, pageLines, ocrAvailable } from '../lib/doctext.js';
import { analyze, detectFollowups, parseQuestion, termScore, overlap, MEETING_TYPES, type PageText } from '../lib/minutes-analysis.js';
import { storeAttachment, readAttachment, sha256, deleteAttachmentIfUnused } from '../lib/storage.js';
import { todayCasablanca } from '../lib/kpi-core.js';
import { norm } from '../lib/matchsheet.js';
import { executeDeletion } from '../lib/deletion.js';

export const archives = Router();
const cid = (req: any) => req.user!.club_id as number;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const LEVELS = ['interne', 'comite', 'restreint', 'confidentiel'] as const;
const ITEM_STATUSES = ['a_confirmer', 'validee', 'en_cours', 'realisee', 'reportee', 'annulee', 'a_faire'] as const;
const DONE = ['realisee', 'annulee'];

// ------------------------------------------------------------ Confidentialité (filtre SQL appliqué partout)
function access(req: any, alias = 'd', start = 1) {
  const levels = levelsFor(req.user.role as Role, req.user.perms);
  return { sql: `${alias}.club_id=$${start} AND ${alias}.confidentiality = ANY($${start + 1}::text[]) AND (cardinality(${alias}.allowed_roles)=0 OR $${start + 2} = ANY(${alias}.allowed_roles))`, params: [cid(req), levels, req.user.role] };
}
async function loadDoc(req: any, id: any) {
  const a = access(req, 'd', 2);
  const d = await one<any>(`SELECT d.* FROM meeting_documents d WHERE d.id=$1 AND ${a.sql}`, [Number(id), ...a.params]);
  if (!d) throw new HttpError(404, 'Document introuvable ou non autorisé.');
  return d;
}
async function loadItem(req: any, id: any) {
  const a = access(req, 'd', 2);
  const it = await one<any>(`SELECT i.* FROM meeting_items i JOIN meeting_documents d ON d.id=i.document_id WHERE i.id=$1 AND ${a.sql}`, [Number(id), ...a.params]);
  if (!it) throw new HttpError(404, 'Élément introuvable ou non autorisé.');
  return it;
}
const logAccess = (req: any, documentId: number | null, action: string, detail?: string, db?: any) =>
  (db ? db.query.bind(db) : q)('INSERT INTO document_access_log(club_id,user_id,document_id,action,detail) VALUES ($1,$2,$3,$4,$5)', [cid(req), req.user.id, documentId, action, detail?.slice(0, 500) ?? null]);
const history = (db: any, itemId: number, req: any, action: string, before: any, after: any, comment?: string | null) =>
  db.query('INSERT INTO meeting_item_history(item_id,user_id,action,before,after,comment) VALUES ($1,$2,$3,$4,$5,$6)', [itemId, req.user.id, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, comment ?? null]);

// ------------------------------------------------------------ Lecture du texte (PDF texte / OCR, DOCX, TXT)
const MIMES: Record<string, string> = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt: 'text/plain', md: 'text/markdown' };
export async function readDocument(buf: Uint8Array, filename: string, forceOcr = false): Promise<{ pages: PageText[]; method: string; quality: number | null; warnings: string[]; mime: string }> {
  const ext = (filename.split('.').pop() ?? '').toLowerCase();
  const isPdf = buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;
  if (isPdf) {
    const doc = await readPdf(buf, { forceOcr, maxPages: 60 });
    const pages = doc.pages.map((p) => ({ page: p.page, text: pageLines(p).map((l) => l.cells.map((c) => c.text).join('  ')).join('\n') }));
    const conf = doc.pages.length ? doc.pages.reduce((s, p) => s + p.confidence, 0) / doc.pages.length : 0;
    return { pages, method: doc.method, quality: Math.round(conf * 100) / 100, warnings: [...doc.warnings, ...doc.pages.flatMap((p) => p.warnings.map((w) => `Page ${p.page} : ${w}`))], mime: MIMES.pdf };
  }
  if (ext === 'docx' || (buf[0] === 0x50 && buf[1] === 0x4b)) {
    const mammoth: any = (await import('mammoth')).default ?? (await import('mammoth'));
    const input = typeof window === 'undefined' ? { buffer: Buffer.from(buf) } : { arrayBuffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
    const r = await mammoth.extractRawText(input);
    return { pages: [{ page: null, text: r.value }], method: 'docx', quality: 1, warnings: ['Document Word : la pagination n’existe pas dans le fichier, les références indiquent le passage (sans numéro de page).'], mime: MIMES.docx };
  }
  if (ext === 'txt' || ext === 'md') {
    let text = new TextDecoder('utf-8', { fatal: false }).decode(buf).replace(/^﻿/, '');
    if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf);
    return { pages: [{ page: null, text }], method: 'txt', quality: 1, warnings: [], mime: ext === 'md' ? MIMES.md : MIMES.txt };
  }
  throw new HttpError(400, 'Format non pris en charge : PDF (texte ou scanné), DOCX ou TXT.');
}

// ------------------------------------------------------------ Propositions de liens (jamais confirmées automatiquement)
async function suggestLinks(db: any, clubId: number, item: any) {
  const out: { type: string; id: number; label: string; reason: string }[] = [];
  const text = item.text as string;
  const consider = (type: string, id: number, label: string, amount: number | null) => {
    const s = termScore(label, [...new Set(norm(text).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 5).map((w) => w.replace(/(s|x)$/, '')))]);
    const o = overlap(text, label);
    const sameAmount = item.amount_cents != null && amount != null && Number(amount) === Number(item.amount_cents);
    if (sameAmount || (o.shared >= 2 && o.score >= 0.5) || s >= 0.6) out.push({ type, id, label, reason: sameAmount ? 'Montant identique' : `Termes communs (${Math.round(Math.max(o.score, s) * 100)} %)` });
  };
  if (item.financial_impact) {
    for (const c of (await db.query(`SELECT c.id, c.title, c.total_cents, tp.name tp FROM contracts c LEFT JOIN third_parties tp ON tp.id=c.third_party_id WHERE c.club_id=$1`, [clubId])).rows) consider('contract', c.id, `${c.title}${c.tp ? ` (${c.tp})` : ''}`, c.total_cents);
    for (const c of (await db.query(`SELECT id, name, kind FROM categories WHERE club_id=$1`, [clubId])).rows) consider('budget_category', c.id, `${c.kind === 'recette' ? 'Recettes' : 'Dépenses'} — ${c.name}`, null);
    for (const e of (await db.query(`SELECT e.id, e.reference, e.committed_cents, e.notes, c.name cat, tp.name tp FROM expenses e JOIN categories c ON c.id=e.category_id LEFT JOIN third_parties tp ON tp.id=e.third_party_id WHERE e.club_id=$1 ORDER BY e.commitment_date DESC LIMIT 400`, [clubId])).rows)
      consider('expense', e.id, `Dépense ${e.reference} — ${e.cat}${e.tp ? `, ${e.tp}` : ''}${e.notes ? `, ${e.notes}` : ''}`, e.committed_cents);
    for (const r of (await db.query(`SELECT r.id, r.reference, r.planned_cents, r.notes, c.name cat, tp.name tp FROM revenues r JOIN categories c ON c.id=r.category_id LEFT JOIN third_parties tp ON tp.id=r.third_party_id WHERE r.club_id=$1 ORDER BY r.op_date DESC LIMIT 400`, [clubId])).rows)
      consider('revenue', r.id, `Recette ${r.reference} — ${r.cat}${r.tp ? `, ${r.tp}` : ''}${r.notes ? `, ${r.notes}` : ''}`, r.planned_cents);
  }
  for (const k of (await db.query(`SELECT id, code, name FROM kpi_definitions WHERE club_id=$1`, [clubId])).rows) consider('kpi', k.id, `${k.code} — ${k.name}`, null);
  for (const a of (await db.query(`SELECT id, title FROM actions WHERE club_id=$1`, [clubId])).rows) consider('action', a.id, `Plan d'action — ${a.title}`, null);
  // les meilleures propositions par type
  const byType = new Map<string, typeof out>();
  for (const s of out) (byType.get(s.type) ?? byType.set(s.type, []).get(s.type)!).push(s);
  return [...byType.values()].flatMap((l) => l.slice(0, 3));
}

// ------------------------------------------------------------ Analyse + enregistrement des éléments
async function analyzeInto(c: any, req: any, docId: number, pages: PageText[], keepConfirmed: boolean) {
  const clubId = cid(req);
  const a = analyze(pages);
  await c.query('DELETE FROM meeting_chunks WHERE document_id=$1', [docId]);
  for (const u of a.units) await c.query('INSERT INTO meeting_chunks(document_id,page,position,text) VALUES ($1,$2,$3,$4)', [docId, u.page, u.position, u.text]);
  if (keepConfirmed) await c.query(`DELETE FROM meeting_items WHERE document_id=$1 AND validation_status='propose' AND created_by IS NULL`, [docId]);
  const kept = keepConfirmed ? (await c.query('SELECT source_passage, kind FROM meeting_items WHERE document_id=$1', [docId])).rows : [];
  const ids: number[] = [];
  let lastDecision: number | null = null;
  for (const it of a.items) {
    if (kept.some((k: any) => k.source_passage === it.source_passage && k.kind === it.kind)) continue;
    const r = (await c.query(`INSERT INTO meeting_items(club_id,document_id,kind,text,source_passage,page,position,confidence,nature,status,responsible,due_date,due_text,amount_cents,financial_impact,needs_committee,theme,parent_item_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [clubId, docId, it.kind, it.text, it.source_passage, it.page, it.position, it.confidence, it.nature, it.status, it.responsible, it.due_date, it.due_text, it.amount_cents, it.financial_impact, it.needs_committee, it.theme,
       it.kind === 'action' && it.cues.includes('action découlant de la décision') ? lastDecision : null])).rows[0];
    if (it.kind === 'decision') lastDecision = r.id;
    ids.push(r.id);
    for (const s of await suggestLinks(c, clubId, r))
      await c.query(`INSERT INTO meeting_item_links(item_id,target_type,target_id,target_label,reason) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [r.id, s.type, s.id, s.label, s.reason]);
  }
  // Suivi : décisions / actions / problèmes des documents antérieurs du club mentionnés dans celui-ci
  const doc = (await c.query('SELECT meeting_date, created_at FROM meeting_documents WHERE id=$1', [docId])).rows[0];
  const prior = (await c.query(`SELECT i.id, i.text, i.status, i.kind FROM meeting_items i JOIN meeting_documents d ON d.id=i.document_id
      WHERE i.club_id=$1 AND i.document_id<>$2 AND i.kind IN ('decision','action','probleme','risque') AND i.validation_status<>'rejete'
        AND (d.meeting_date IS NULL OR $3::date IS NULL OR d.meeting_date <= $3::date) AND d.created_at <= $4`, [clubId, docId, doc.meeting_date, doc.created_at])).rows;
  const fups = detectFollowups(prior, a.units);
  for (const f of fups) await c.query(`INSERT INTO meeting_followups(item_id,document_id,kind,passage,page,score) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [f.item_id, docId, f.kind, f.passage, f.page, f.score]);
  return { analysis: a, items: ids.length, followups: fups.length };
}

// ------------------------------------------------------------ Référentiels
archives.get('/archives/meta', requirePerm('archives.read'), ah(async (req: any, res) => {
  const levels = levelsFor(req.user.role, req.user.perms);
  res.json({ meeting_types: MEETING_TYPES, levels: LEVELS.map((l) => ({ value: l, label: CONFIDENTIALITY_LABELS[l], allowed: levels.includes(l) })), roles: ROLE_LABELS, ocr_available: ocrAvailable(),
    statuses: { a_confirmer: 'À confirmer', validee: 'Validée', en_cours: 'En cours', realisee: 'Réalisée', reportee: 'Reportée', annulee: 'Annulée', a_faire: 'À faire' } });
}));

// ------------------------------------------------------------ Import
archives.post('/archives/documents', requirePerm('archives.import'), upload.single('file'), ah(async (req: any, res) => {
  const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  const clubId = cid(req); const buf = new Uint8Array(f.buffer); const hash = sha256(buf);
  const level = (req.body.confidentiality || 'interne') as typeof LEVELS[number];
  if (!LEVELS.includes(level)) throw new HttpError(400, 'Niveau de confidentialité invalide.');
  if (!levelsFor(req.user.role, req.user.perms).includes(level)) throw new HttpError(403, 'Vous ne pouvez pas classer un document à un niveau de confidentialité auquel vous n’avez pas accès.');
  const dup = await q<any>(`SELECT id, title, created_at FROM meeting_documents WHERE club_id=$1 AND file_sha256=$2`, [clubId, hash]);
  if (dup.length && req.body.allow_duplicate !== '1') throw new HttpError(409, 'Ce document est déjà archivé.', { code: 'doublon', documents: dup.map((d) => ({ id: d.id, created_at: d.created_at })) });
  const read = await readDocument(buf, f.originalname || 'document', req.body.force_ocr === '1');
  const a0 = analyze(read.pages);
  const meta = a0.meta; const form = req.body;
  const pick = (formVal: any, m: any) => (formVal != null && String(formVal).trim() !== '' ? String(formVal).trim() : m?.value ?? null);
  const metaProv = Object.fromEntries(Object.entries(meta).filter(([, v]) => v).map(([k, v]) => [k, { page: (v as any).page, passage: (v as any).passage, value: (v as any).value }]));
  const title = pick(form.title, meta.title) ?? (f.originalname || 'Document sans titre');
  const date = pick(form.meeting_date, meta.meeting_date);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Date de réunion invalide.');
  const type = pick(form.meeting_type, meta.meeting_type);
  const empty = !read.pages.some((p) => p.text.trim().length > 20);
  const row = await tx(async (c) => {
    const att = await storeAttachment(c, clubId, req.user.id, Buffer.from(buf), f.originalname || 'document', read.mime);
    const d = (await c.query(`INSERT INTO meeting_documents(club_id,title,meeting_type,meeting_date,participants,service,author,attachment_id,file_sha256,filename,mime,method,quality,pages,summary,keywords,themes,metadata_prov,warnings,processing_status,confidentiality,created_by,updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$22) RETURNING *`,
      [clubId, title.slice(0, 300), type, date, meta.participants?.value ?? [], pick(form.service, meta.service), pick(form.author, meta.author), att.id, hash, att.filename, read.mime, read.method, read.quality,
       JSON.stringify(read.pages), JSON.stringify(a0.summary), a0.keywords, a0.themes, JSON.stringify(metaProv), [...read.warnings, ...a0.warnings], empty ? 'illisible' : 'en_revision', level, req.user.id])).rows[0];
    const r = await analyzeInto(c, req, d.id, read.pages, false);
    await audit(req, 'import', 'meeting_documents', d.id, null, { titre: d.title, fichier: d.filename, methode: d.method, confidentialite: level, elements: r.items, suivis: r.followups }, 'Archivage d’un compte rendu', c);
    return d;
  });
  res.status(201).json({ id: row.id });
}));

archives.post('/archives/documents/:id/reanalyze', requirePerm('archives.edit'), ah(async (req: any, res) => {
  const d = await loadDoc(req, req.params.id);
  const a = await one<any>('SELECT storage_name FROM attachments WHERE id=$1', [d.attachment_id]);
  const read = await readDocument(new Uint8Array(await readAttachment(a.storage_name)), d.filename, !!req.body?.force_ocr);
  const r = await tx(async (c) => {
    const an = await analyzeInto(c, req, d.id, read.pages, true);
    await c.query(`UPDATE meeting_documents SET pages=$2, method=$3, quality=$4, summary=$5, keywords=$6, themes=$7, warnings=$8, updated_by=$9, updated_at=now() WHERE id=$1`,
      [d.id, JSON.stringify(read.pages), read.method, read.quality, JSON.stringify(an.analysis.summary), an.analysis.keywords, an.analysis.themes, [...read.warnings, ...an.analysis.warnings], req.user.id]);
    await audit(req, 'update', 'meeting_documents', d.id, null, { nouvelle_analyse: true, ocr_force: !!req.body?.force_ocr }, 'Nouvelle analyse (les éléments déjà confirmés sont conservés)', c);
    return an;
  });
  res.json({ items: r.items, followups: r.followups });
}));

// ------------------------------------------------------------ Consultation
archives.get('/archives/documents', requirePerm('archives.read'), ah(async (req: any, res) => {
  const a = access(req); const p: any[] = [...a.params]; let where = a.sql;
  const add = (cond: string, v: any) => { p.push(v); where += ` AND ${cond.replace('?', `$${p.length}`)}`; };
  if (req.query.from) add('d.meeting_date >= ?', req.query.from); if (req.query.to) add('d.meeting_date <= ?', req.query.to);
  if (req.query.meeting_type) add('d.meeting_type = ?', req.query.meeting_type); if (req.query.service) add('d.service ILIKE ?', `%${req.query.service}%`);
  if (req.query.status) add('d.processing_status = ?', req.query.status); if (req.query.q) add('d.title ILIKE ?', `%${req.query.q}%`);
  res.json(await q(`SELECT d.id, d.title, d.meeting_type, d.meeting_date, d.service, d.author, d.method, d.quality, d.processing_status, d.confidentiality, d.themes, d.filename, d.created_at,
      u.full_name created_by_name,
      (SELECT COUNT(*)::int FROM meeting_items i WHERE i.document_id=d.id AND i.kind='decision' AND i.validation_status<>'rejete') decisions,
      (SELECT COUNT(*)::int FROM meeting_items i WHERE i.document_id=d.id AND i.kind='action' AND i.validation_status<>'rejete') actions,
      (SELECT COUNT(*)::int FROM meeting_items i WHERE i.document_id=d.id AND i.validation_status='propose') a_valider
    FROM meeting_documents d LEFT JOIN users u ON u.id=d.created_by WHERE ${where} ORDER BY d.meeting_date DESC NULLS LAST, d.created_at DESC`, p));
}));

async function itemsWithDetails(where: string, params: any[]) {
  const items = await q<any>(`SELECT i.*, d.title document_title, d.meeting_date, d.meeting_type, d.confidentiality, uv.full_name validated_by_name
    FROM meeting_items i JOIN meeting_documents d ON d.id=i.document_id LEFT JOIN users uv ON uv.id=i.validated_by WHERE ${where} ORDER BY d.meeting_date DESC NULLS LAST, i.position`, params);
  if (!items.length) return items;
  const ids = items.map((i) => i.id);
  const links = await q<any>(`SELECT * FROM meeting_item_links WHERE item_id = ANY($1::int[]) AND status<>'rejete' ORDER BY status DESC, id`, [ids]);
  const today = todayCasablanca();
  return items.map((i) => ({ ...i, overdue: i.kind === 'action' && i.due_date && i.due_date < today && !DONE.includes(i.status) && i.validation_status !== 'rejete', links: links.filter((l) => l.item_id === i.id) }));
}

archives.get('/archives/documents/:id', requirePerm('archives.read'), ah(async (req: any, res) => {
  const d = await loadDoc(req, req.params.id);
  const a = access(req, 'd', 2);
  const items = await itemsWithDetails(`i.document_id=$1 AND ${a.sql}`, [d.id, ...a.params]);
  // suivis : (1) ce document mentionne des éléments antérieurs ; (2) des documents ultérieurs mentionnent les éléments de celui-ci — uniquement documents autorisés
  const a3 = access(req, 'd', 3); const a3b = access(req, 'd2', 3);
  const followups = await q<any>(`SELECT f.*, i.text item_text, i.kind item_kind, i.status item_status, i.document_id item_document_id, d.title item_document_title, d.meeting_date item_meeting_date,
      d2.title followup_document_title, d2.meeting_date followup_meeting_date
    FROM meeting_followups f JOIN meeting_items i ON i.id=f.item_id JOIN meeting_documents d ON d.id=i.document_id JOIN meeting_documents d2 ON d2.id=f.document_id
    WHERE (f.document_id=$1 OR i.document_id=$2) AND ${a3.sql} AND ${a3b.sql} ORDER BY f.id`, [d.id, d.id, ...a3.params]);
  const users = await q<any>('SELECT id, full_name FROM users WHERE id = ANY($1::int[])', [[d.created_by, d.updated_by, d.validated_by].filter(Boolean)]);
  const uname = (x: number | null) => users.find((u) => u.id === x)?.full_name ?? null;
  const accesses = userCan(req, 'audit.read') ? await q(`SELECT l.action, l.at, l.detail, u.full_name FROM document_access_log l LEFT JOIN users u ON u.id=l.user_id WHERE l.document_id=$1 ORDER BY l.at DESC LIMIT 50`, [d.id]) : null;
  await logAccess(req, d.id, 'consultation');
  res.json({ ...d, created_by_name: uname(d.created_by), updated_by_name: uname(d.updated_by), validated_by_name: uname(d.validated_by), items, followups, accesses });
}));

archives.get('/archives/documents/:id/file', requirePerm('archives.read'), ah(async (req: any, res) => {
  const d = await loadDoc(req, req.params.id);
  const a = await one<any>('SELECT * FROM attachments WHERE id=$1 AND club_id=$2', [d.attachment_id, cid(req)]);
  if (!a) throw new HttpError(404, 'Fichier original introuvable.');
  await logAccess(req, d.id, 'telechargement');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${encodeURIComponent(a.filename)}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(await readAttachment(a.storage_name));
}));

// ------------------------------------------------------------ Corrections des métadonnées
const docSchema = z.object({
  title: zText(300).min(2), meeting_type: opt(z.enum(Object.keys(MEETING_TYPES) as [string, ...string[]])), meeting_date: opt(zDate), participants: z.array(zText(120)).max(80).optional(),
  service: opt(zText(120)), author: opt(zText(120)), confidentiality: z.enum(LEVELS), allowed_roles: z.array(z.string()).max(8).optional(), reason: opt(zText(300)),
});
archives.put('/archives/documents/:id', requirePerm('archives.edit'), ah(async (req: any, res) => {
  const d = await loadDoc(req, req.params.id); const v = parse(docSchema, req.body);
  const lv = levelsFor(req.user.role, req.user.perms);
  if (!lv.includes(v.confidentiality)) throw new HttpError(403, 'Niveau de confidentialité non autorisé pour votre rôle.');
  const roles = (v.allowed_roles ?? []).filter((r) => r in ROLE_LABELS);
  if (roles.length && !roles.includes(req.user.role)) throw new HttpError(400, 'Vous ne pouvez pas restreindre un document à des rôles qui vous excluent.');
  const changedLevel = v.confidentiality !== d.confidentiality || JSON.stringify(roles) !== JSON.stringify(d.allowed_roles);
  if (changedLevel && !v.reason) throw new HttpError(400, 'Indiquez le motif du changement de confidentialité.');
  const row = await one<any>(`UPDATE meeting_documents SET title=$2, meeting_type=$3, meeting_date=$4, participants=$5, service=$6, author=$7, confidentiality=$8, allowed_roles=$9, updated_by=$10, updated_at=now() WHERE id=$1 RETURNING *`,
    [d.id, v.title, v.meeting_type ?? null, v.meeting_date ?? null, v.participants ?? d.participants, v.service ?? null, v.author ?? null, v.confidentiality, roles, req.user.id]);
  const pickF = (x: any) => ({ title: x.title, meeting_type: x.meeting_type, meeting_date: x.meeting_date, participants: x.participants, service: x.service, author: x.author, confidentialite: x.confidentiality, roles: x.allowed_roles });
  await audit(req, changedLevel ? 'confidentiality' : 'update', 'meeting_documents', d.id, pickF(d), pickF(row), v.reason ?? null);
  res.json({ ok: true });
}));
/** Suppression d'un document archivé (et de ses éléments extraits). Les plans d'action créés depuis ce document sont conservés. */
archives.delete('/archives/documents/:id', requirePerm('archives.edit'), ah(async (req: any, res) => {
  const d = await loadDoc(req, req.params.id);
  const reason = String(req.body?.reason ?? '').trim().slice(0, 300) || null;
  const items = await q<any>('SELECT id, kind, text, validation_status, proof_attachment_id, action_id FROM meeting_items WHERE document_id=$1', [d.id]);
  await tx((c) => executeDeletion(c, req, 'meeting_documents', d.id, reason));
  res.json({ ok: true, actions_conservees: items.filter((i) => i.action_id).length });
}));
archives.post('/archives/documents/:id/validate', requirePerm('archives.edit'), ah(async (req: any, res) => {
  const d = await loadDoc(req, req.params.id);
  await q(`UPDATE meeting_documents SET processing_status='valide', validated_by=$2, validated_at=now() WHERE id=$1`, [d.id, req.user.id]);
  await audit(req, 'validate', 'meeting_documents', d.id, { statut: d.processing_status }, { statut: 'valide' }, 'Fiche du document vérifiée');
  res.json({ ok: true });
}));

// ------------------------------------------------------------ Éléments : ajout manuel, correction, confirmation
const itemSchema = z.object({
  kind: z.enum(['decision', 'action', 'probleme', 'risque', 'proposition']), text: zText(2000).min(3), status: opt(z.enum(ITEM_STATUSES)), responsible: opt(zText(160)), due_date: opt(zDate),
  priority: opt(z.enum(['haute', 'moyenne', 'basse'])), theme: opt(zText(80)), service: opt(zText(120)), needs_committee: z.boolean().optional(), financial_impact: z.boolean().optional(),
  amount_cents: opt(z.number().int().min(0)), follow_up_comment: opt(zText(2000)), comment: opt(zText(500)),
});
archives.post('/archives/documents/:id/items', requirePerm('archives.edit'), ah(async (req: any, res) => {
  const d = await loadDoc(req, req.params.id);
  const v = parse(itemSchema.extend({ source_passage: zText(4000).min(3), page: opt(z.number().int().min(1)) }), req.body);
  const r = await tx(async (c) => {
    const it = (await c.query(`INSERT INTO meeting_items(club_id,document_id,kind,text,source_passage,page,confidence,nature,status,responsible,due_date,priority,theme,service,needs_committee,financial_impact,amount_cents,validation_status,validated_by,validated_at,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,1,'fait',$7,$8,$9,$10,$11,$12,$13,$14,$15,'confirme',$16,now(),$16) RETURNING *`,
      [cid(req), d.id, v.kind, v.text, v.source_passage, v.page ?? null, v.status ?? (v.kind === 'decision' ? 'validee' : v.kind === 'action' ? 'a_faire' : null), v.responsible ?? null, v.due_date ?? null, v.priority ?? null, v.theme ?? null, v.service ?? null, !!v.needs_committee, !!v.financial_impact, v.amount_cents ?? null, req.user.id])).rows[0];
    await history(c, it.id, req, 'ajout_manuel', null, it, v.comment);
    return it;
  });
  res.status(201).json(r);
}));
archives.put('/archives/items/:id', requirePerm('archives.edit'), ah(async (req: any, res) => {
  const it = await loadItem(req, req.params.id); const v = parse(itemSchema, req.body);
  const fields = ['kind', 'text', 'status', 'responsible', 'due_date', 'priority', 'theme', 'service', 'needs_committee', 'financial_impact', 'amount_cents', 'follow_up_comment'] as const;
  const next: any = {}; for (const k of fields) next[k] = (v as any)[k] ?? (k === 'needs_committee' || k === 'financial_impact' ? false : null);
  const before: any = {}, after: any = {};
  for (const k of fields) if (JSON.stringify(it[k] ?? null) !== JSON.stringify(next[k])) { before[k] = it[k]; after[k] = next[k]; }
  if (!Object.keys(after).length) return res.json(it);
  const row = await tx(async (c) => {
    const r = (await c.query(`UPDATE meeting_items SET kind=$2, text=$3, status=$4, responsible=$5, due_date=$6, priority=$7, theme=$8, service=$9, needs_committee=$10, financial_impact=$11, amount_cents=$12, follow_up_comment=$13, updated_at=now() WHERE id=$1 RETURNING *`,
      [it.id, ...fields.map((k) => next[k])])).rows[0];
    await history(c, it.id, req, 'modification', before, after, v.comment);
    if ('status' in after || 'responsible' in after || 'due_date' in after || 'kind' in after) await audit(req, 'update', 'meeting_items', it.id, before, after, v.comment ?? null, c);
    return r;
  });
  res.json(row);
}));
archives.post('/archives/items/:id/:decision', requirePerm('archives.edit'), ah(async (req: any, res, next) => {
  const dec = String(req.params.decision); if (!['confirm', 'reject'].includes(dec)) return next();
  const it = await loadItem(req, req.params.id);
  const status = dec === 'confirm' ? 'confirme' : 'rejete';
  if (dec === 'reject' && !String(req.body?.comment ?? '').trim()) throw new HttpError(400, 'Indiquez pourquoi cet élément est rejeté (mauvaise lecture, simple discussion…).');
  await tx(async (c) => {
    await c.query(`UPDATE meeting_items SET validation_status=$2, validated_by=$3, validated_at=now(), status = CASE WHEN $2='confirme' AND kind='decision' AND status='a_confirmer' THEN 'validee' ELSE status END, updated_at=now() WHERE id=$1`, [it.id, status, req.user.id]);
    await history(c, it.id, req, dec === 'confirm' ? 'confirmation' : 'rejet', { validation_status: it.validation_status }, { validation_status: status }, req.body?.comment ?? null);
    await audit(req, dec === 'confirm' ? 'validate' : 'reject', 'meeting_items', it.id, { validation_status: it.validation_status }, { validation_status: status, kind: it.kind, text: it.text.slice(0, 200) }, req.body?.comment ?? null, c);
  });
  res.json({ ok: true });
}));
archives.get('/archives/items/:id/history', requirePerm('archives.read'), ah(async (req: any, res) => {
  const it = await loadItem(req, req.params.id);
  res.json(await q(`SELECT h.*, u.full_name user_name FROM meeting_item_history h LEFT JOIN users u ON u.id=h.user_id WHERE h.item_id=$1 ORDER BY h.at`, [it.id]));
}));
archives.post('/archives/items/:id/proof', requirePerm('archives.edit'), upload.single('file'), ah(async (req: any, res) => {
  const it = await loadItem(req, req.params.id); const f = req.file; if (!f) throw new HttpError(400, 'Aucun fichier reçu.');
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(f.mimetype)) throw new HttpError(400, 'Justificatif : PDF, JPEG ou PNG.');
  await tx(async (c) => {
    const att = await storeAttachment(c, cid(req), req.user.id, f.buffer, f.originalname, f.mimetype);
    await c.query('UPDATE meeting_items SET proof_attachment_id=$2, updated_at=now() WHERE id=$1', [it.id, att.id]);
    await history(c, it.id, req, 'justificatif', null, { fichier: att.filename }, null);
  });
  res.json({ ok: true });
}));
archives.get('/archives/items/:id/proof', requirePerm('archives.read'), ah(async (req: any, res) => {
  const it = await loadItem(req, req.params.id); if (!it.proof_attachment_id) throw new HttpError(404, 'Aucun justificatif.');
  const a = await one<any>('SELECT * FROM attachments WHERE id=$1', [it.proof_attachment_id]);
  await logAccess(req, it.document_id, 'telechargement', `justificatif élément ${it.id}`);
  res.setHeader('Content-Type', a.mime); res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(a.filename)}"`); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(await readAttachment(a.storage_name));
}));

// ------------------------------------------------------------ Liens vers finances, KPI, plans d'action (confirmation obligatoire)
const TARGET_PERM: Record<string, string> = { expense: 'finance.read', revenue: 'finance.read', budget_category: 'finance.read', contract: 'contracts.read', kpi: 'kpi.read', action: 'governance.read' };
async function targetLabel(clubId: number, type: string, id: number): Promise<string | null> {
  const r = type === 'expense' ? await one<any>(`SELECT 'Dépense ' || reference l FROM expenses WHERE id=$1 AND club_id=$2`, [id, clubId])
    : type === 'revenue' ? await one<any>(`SELECT 'Recette ' || reference l FROM revenues WHERE id=$1 AND club_id=$2`, [id, clubId])
    : type === 'contract' ? await one<any>(`SELECT title l FROM contracts WHERE id=$1 AND club_id=$2`, [id, clubId])
    : type === 'budget_category' ? await one<any>(`SELECT name l FROM categories WHERE id=$1 AND club_id=$2`, [id, clubId])
    : type === 'kpi' ? await one<any>(`SELECT code || ' — ' || name l FROM kpi_definitions WHERE id=$1 AND club_id=$2`, [id, clubId])
    : await one<any>(`SELECT 'Plan d''action — ' || title l FROM actions WHERE id=$1 AND club_id=$2`, [id, clubId]);
  return r?.l ?? null;
}
archives.post('/archives/items/:id/links', requirePerm('archives.edit'), ah(async (req: any, res) => {
  const it = await loadItem(req, req.params.id);
  const v = parse(z.object({ target_type: z.enum(['expense', 'revenue', 'contract', 'budget_category', 'kpi', 'action']), target_id: zId }), req.body);
  if (!userCan(req, TARGET_PERM[v.target_type] as any)) throw new HttpError(403, 'Vous n’avez pas accès à ce type de données.');
  const label = await targetLabel(cid(req), v.target_type, v.target_id); if (!label) throw new HttpError(400, 'Élément cible introuvable.');
  const r = await one<any>(`INSERT INTO meeting_item_links(item_id,target_type,target_id,target_label,reason,status,created_by,decided_by,decided_at) VALUES ($1,$2,$3,$4,'Lien ajouté manuellement','confirme',$5,$5,now())
    ON CONFLICT (item_id,target_type,target_id) DO UPDATE SET status='confirme', decided_by=$5, decided_at=now() RETURNING *`, [it.id, v.target_type, v.target_id, label, req.user.id]);
  await audit(req, 'link', 'meeting_items', it.id, null, { lien: `${v.target_type}:${v.target_id}`, libelle: label }, 'Lien confirmé (aucune donnée financière modifiée)');
  res.status(201).json(r);
}));
archives.post('/archives/links/:id/:decision', requirePerm('archives.edit'), ah(async (req: any, res, next) => {
  const dec = String(req.params.decision); if (!['confirm', 'reject'].includes(dec)) return next();
  const l = await one<any>('SELECT * FROM meeting_item_links WHERE id=$1', [Number(req.params.id)]); if (!l) throw new HttpError(404, 'Lien introuvable.');
  await loadItem(req, l.item_id);
  if (!userCan(req, TARGET_PERM[l.target_type] as any)) throw new HttpError(403, 'Vous n’avez pas accès à ce type de données.');
  await q(`UPDATE meeting_item_links SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1`, [l.id, dec === 'confirm' ? 'confirme' : 'rejete', req.user.id]);
  await audit(req, dec === 'confirm' ? 'link' : 'unlink', 'meeting_items', l.item_id, { statut: l.status }, { lien: `${l.target_type}:${l.target_id}`, statut: dec === 'confirm' ? 'confirme' : 'rejete' }, 'Lien proposé : décision de l’utilisateur (aucune donnée financière modifiée)');
  res.json({ ok: true });
}));
archives.get('/archives/kpi-options', requirePerm('kpi.read'), ah(async (req: any, res) => { res.json(await q('SELECT id, code, name FROM kpi_definitions WHERE club_id=$1 ORDER BY code', [cid(req)])); }));
archives.get('/archives/linked', requirePerm('archives.read'), ah(async (req: any, res) => {
  const a = access(req, 'd', 3);
  res.json(await q(`SELECT i.id, i.kind, i.text, i.status, i.validation_status, i.page, d.id document_id, d.title document_title, d.meeting_date
    FROM meeting_item_links l JOIN meeting_items i ON i.id=l.item_id JOIN meeting_documents d ON d.id=i.document_id
    WHERE l.target_type=$1 AND l.target_id=$2 AND l.status='confirme' AND ${a.sql} ORDER BY d.meeting_date DESC NULLS LAST`, [String(req.query.target_type), Number(req.query.target_id), ...a.params]));
}));
/** Plan d'action créé explicitement depuis une décision ou action confirmée (responsable et échéance saisis par l'utilisateur). */
archives.post('/archives/items/:id/create-action', requirePerm('governance.write'), ah(async (req: any, res) => {
  if (!userCan(req, 'archives.edit')) throw new HttpError(403, 'Accès refusé.');
  const it = await loadItem(req, req.params.id);
  if (it.validation_status !== 'confirme') throw new HttpError(409, 'Confirmez d’abord cet élément.');
  if (it.action_id) throw new HttpError(409, 'Un plan d’action existe déjà pour cet élément.');
  const v = parse(z.object({ title: zText(200).min(3), responsible: zText(120).min(2), due_date: zDate, decision_date: opt(zDate), budget_cents: opt(z.number().int().min(0)), expected_result: opt(zText(1000)) }), req.body);
  const doc = await one<any>('SELECT meeting_date FROM meeting_documents WHERE id=$1', [it.document_id]);
  const r = await tx(async (c) => {
    const a = (await c.query(`INSERT INTO actions(club_id,title,responsible,decision_date,due_date,budget_cents,expected_result,comment,source_item_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [cid(req), v.title, v.responsible, v.decision_date ?? doc?.meeting_date ?? todayCasablanca(), v.due_date, v.budget_cents ?? null, v.expected_result ?? null, `Issu du compte rendu : « ${it.source_passage.slice(0, 300)} »`, it.id, req.user.id])).rows[0];
    await c.query('UPDATE meeting_items SET action_id=$2, updated_at=now() WHERE id=$1', [it.id, a.id]);
    await c.query(`INSERT INTO meeting_item_links(item_id,target_type,target_id,target_label,reason,status,created_by,decided_by,decided_at) VALUES ($1,'action',$2,$3,'Plan d''action créé depuis le compte rendu','confirme',$4,$4,now()) ON CONFLICT DO NOTHING`, [it.id, a.id, `Plan d'action — ${a.title}`, req.user.id]);
    await history(c, it.id, req, 'plan_action', null, { action_id: a.id, titre: a.title }, null);
    await audit(req, 'create', 'actions', a.id, null, a, `Créé depuis l’élément ${it.id} d’un compte rendu`, c);
    return a;
  });
  res.status(201).json(r);
}));

// ------------------------------------------------------------ Suivi dans le temps
archives.get('/archives/followups', requirePerm('archives.read'), ah(async (req: any, res) => {
  const a = access(req, 'd', 1); const b = access(req, 'd2', 1);
  res.json(await q(`SELECT f.*, i.text item_text, i.kind item_kind, i.status item_status, i.due_date item_due_date, i.document_id item_document_id, d.title item_document_title, d.meeting_date item_meeting_date,
      d2.title followup_document_title, d2.meeting_date followup_meeting_date
    FROM meeting_followups f JOIN meeting_items i ON i.id=f.item_id JOIN meeting_documents d ON d.id=i.document_id JOIN meeting_documents d2 ON d2.id=f.document_id
    WHERE ${a.sql} AND ${b.sql} ${req.query.status ? `AND f.status=$4` : ''} ORDER BY d2.meeting_date DESC NULLS LAST, f.id`, req.query.status ? [...a.params, String(req.query.status)] : a.params));
}));
archives.post('/archives/followups/:id/:decision', requirePerm('archives.edit'), ah(async (req: any, res, next) => {
  const dec = String(req.params.decision); if (!['confirm', 'reject'].includes(dec)) return next();
  const f = await one<any>('SELECT * FROM meeting_followups WHERE id=$1', [Number(req.params.id)]); if (!f) throw new HttpError(404, 'Suivi introuvable.');
  const it = await loadItem(req, f.item_id); await loadDoc(req, f.document_id);
  const newStatus = dec === 'confirm' && req.body?.apply_status ? ({ realisee_declaree: 'realisee', reportee: 'reportee', annulee: 'annulee', en_cours_declaree: 'en_cours' } as any)[f.kind] ?? null : null;
  if (dec === 'confirm' && f.kind === 'contradiction' && !String(req.body?.comment ?? '').trim()) throw new HttpError(400, 'Contradiction entre documents : indiquez votre analyse en commentaire.');
  await tx(async (c) => {
    await c.query('UPDATE meeting_followups SET status=$2, decided_by=$3, decided_at=now() WHERE id=$1', [f.id, dec === 'confirm' ? 'confirme' : 'rejete', req.user.id]);
    if (newStatus && newStatus !== it.status) {
      await c.query('UPDATE meeting_items SET status=$2, updated_at=now() WHERE id=$1', [it.id, newStatus]);
      await history(c, it.id, req, 'suivi', { status: it.status }, { status: newStatus, source: `document ${f.document_id}, « ${f.passage.slice(0, 200)} »` }, req.body?.comment ?? null);
      await audit(req, 'update', 'meeting_items', it.id, { status: it.status }, { status: newStatus }, `Suivi confirmé d’après un document ultérieur`, c);
    }
  });
  res.json({ ok: true, status_applied: newStatus });
}));

// ------------------------------------------------------------ Registre, tableau de bord, export
function registerFilters(req: any, start: number) {
  const p: any[] = []; let w = '';
  const add = (cond: string, v: any) => { p.push(v); w += ` AND ${cond.replace('?', `$${start + p.length - 1}`)}`; };
  const f = req.query;
  if (f.from) add('d.meeting_date >= ?', f.from); if (f.to) add('d.meeting_date <= ?', f.to);
  if (f.meeting_type) add('d.meeting_type = ?', f.meeting_type); if (f.service) add('(i.service ILIKE ? OR d.service ILIKE $' + (start + p.length) + ')', `%${f.service}%`);
  if (f.responsible) add('i.responsible ILIKE ?', `%${f.responsible}%`); if (f.status) add('i.status = ?', f.status); if (f.priority) add('i.priority = ?', f.priority);
  if (f.kind) add('i.kind = ?', f.kind); if (f.validation) add('i.validation_status = ?', f.validation);
  return { w, p };
}
archives.get('/archives/register', requirePerm('archives.read'), ah(async (req: any, res) => {
  const a = access(req); const f = registerFilters(req, a.params.length + 1);
  let items = await itemsWithDetails(`${a.sql} AND i.validation_status<>'rejete' AND i.kind IN ('decision','action','probleme','risque','proposition')${f.w}`, [...a.params, ...f.p]);
  if (req.query.overdue === '1') items = items.filter((i: any) => i.overdue);
  res.json(items);
}));
archives.get('/archives/dashboard', requirePerm('archives.read'), ah(async (req: any, res) => {
  const a = access(req); const f = registerFilters(req, a.params.length + 1);
  const items = await itemsWithDetails(`${a.sql} AND i.validation_status<>'rejete'${f.w}`, [...a.params, ...f.p]);
  const conf = items.filter((i: any) => i.validation_status === 'confirme');
  const dec = conf.filter((i: any) => i.kind === 'decision'), act = conf.filter((i: any) => i.kind === 'action');
  const pendingFollow = (await one<any>(`SELECT COUNT(*)::int n FROM meeting_followups f JOIN meeting_items i ON i.id=f.item_id JOIN meeting_documents d ON d.id=i.document_id WHERE f.status='a_valider' AND ${a.sql}`, a.params)).n;
  res.json({
    note: 'Les compteurs portent sur les éléments confirmés par un utilisateur ; « à confirmer » regroupe les éléments extraits automatiquement non encore vérifiés.',
    decisions_total: dec.length, a_confirmer: items.filter((i: any) => i.validation_status === 'propose' && ['decision', 'action'].includes(i.kind)).length,
    actions_en_cours: act.filter((i: any) => i.status === 'en_cours' || i.status === 'a_faire').length, actions_en_retard: act.filter((i: any) => i.overdue).length, actions_realisees: act.filter((i: any) => i.status === 'realisee').length,
    sans_responsable: conf.filter((i: any) => ['decision', 'action'].includes(i.kind) && !i.responsible).length, sans_echeance: conf.filter((i: any) => i.kind === 'action' && !i.due_date).length,
    impact_financier: conf.filter((i: any) => ['decision', 'action'].includes(i.kind) && i.financial_impact).length, validation_comite: conf.filter((i: any) => i.needs_committee && !DONE.includes(i.status)).length,
    suivis_a_valider: pendingFollow, documents: (await one<any>(`SELECT COUNT(*)::int n FROM meeting_documents d WHERE ${a.sql}`, a.params)).n,
    en_retard: act.filter((i: any) => i.overdue).slice(0, 20), recentes: dec.slice(0, 10),
  });
}));
archives.get('/archives/export.xlsx', requirePerm('archives.export'), ah(async (req: any, res) => {
  const a = access(req); const f = registerFilters(req, a.params.length + 1);
  const items = await itemsWithDetails(`${a.sql} AND i.validation_status<>'rejete' AND i.kind IN ('decision','action','probleme','risque')${f.w}`, [...a.params, ...f.p]);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Registre des décisions');
  ws.columns = [{ header: 'Type', key: 'kind', width: 12 }, { header: 'Formulation (texte du document)', key: 'text', width: 70 }, { header: 'Document', key: 'doc', width: 40 }, { header: 'Date de réunion', key: 'date', width: 14 },
    { header: 'Page', key: 'page', width: 6 }, { header: 'Statut', key: 'status', width: 14 }, { header: 'Vérification', key: 'val', width: 14 }, { header: 'Responsable', key: 'resp', width: 22 }, { header: 'Échéance', key: 'due', width: 14 },
    { header: 'En retard', key: 'late', width: 10 }, { header: 'Impact financier', key: 'fin', width: 12 }, { header: 'Validation du comité requise', key: 'com', width: 14 }];
  const fr = (d: string | null) => (d ? d.split('-').reverse().join('/') : 'Non renseigné');
  for (const i of items) ws.addRow({ kind: i.kind, text: i.text, doc: i.document_title, date: fr(i.meeting_date), page: i.page ?? '', status: i.status ?? '', val: i.validation_status === 'confirme' ? 'Confirmé' : 'À confirmer',
    resp: i.responsible ?? 'Non renseigné', due: i.due_date ? fr(i.due_date) : i.due_text ?? 'Non renseigné', late: i.overdue ? 'Oui' : '', fin: i.financial_impact ? 'Oui' : '', com: i.needs_committee ? 'Oui' : '' });
  ws.getRow(1).font = { bold: true };
  ws.addRow([]); ws.addRow([`Export du ${fr(todayCasablanca())} — les éléments « À confirmer » ont été extraits automatiquement et n'ont pas encore été vérifiés.`]);
  await logAccess(req, null, 'export', `registre (${items.length} éléments)`);
  await audit(req, 'export', 'meeting_items', null, null, { elements: items.length }, 'Export du registre des décisions');
  const buf = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="registre-decisions.xlsx"');
  res.end(Buffer.from(buf as ArrayBuffer));
}));

// ------------------------------------------------------------ Recherche documentaire sourcée
archives.post('/archives/search', requirePerm('archives.read'), ah(async (req: any, res) => {
  const v = parse(z.object({ question: zText(400).min(3) }), req.body);
  const Q = parseQuestion(v.question);
  const a = access(req); const p: any[] = [...a.params]; let w = a.sql;
  if (Q.year) { p.push(`${Q.year}-01-01`, `${Q.year}-12-31`); w += ` AND d.meeting_date BETWEEN $${p.length - 1} AND $${p.length}`; }
  if (Q.last) { w += ` AND d.id = (SELECT d3.id FROM meeting_documents d3 WHERE ${a.sql.replace(/\bd\./g, 'd3.')} ORDER BY d3.meeting_date DESC NULLS LAST, d3.created_at DESC LIMIT 1)`; }
  const today = todayCasablanca();
  const items = (await itemsWithDetails(`${w} AND i.validation_status<>'rejete'`, p)).filter((i: any) => {
    if (Q.kinds.length && !Q.kinds.includes(i.kind)) return false;
    if (Q.late && !(i.kind === 'action' && i.due_date && i.due_date < today && !DONE.includes(i.status))) return false;
    if (Q.notDone && DONE.includes(i.status)) return false;
    if (Q.noResponsible && i.responsible) return false;
    if (Q.noDeadline && i.due_date) return false;
    if (Q.financial && !i.financial_impact) return false;
    if (Q.committee && !i.needs_committee) return false;
    return true;
  }).map((i: any) => ({ ...i, score: termScore(`${i.text} ${i.theme ?? ''}`, Q.terms) }))
    .filter((i: any) => !Q.terms.length || i.score >= 0.5).sort((x: any, y: any) => y.score - x.score);
  // passages (texte intégral) quand la question porte sur un sujet
  let passages: any[] = [];
  if (Q.terms.length) {
    const chunks = await q<any>(`SELECT c.document_id, c.page, c.position, c.text, d.title document_title, d.meeting_date FROM meeting_chunks c JOIN meeting_documents d ON d.id=c.document_id WHERE ${w}`, p);
    passages = chunks.map((c) => ({ ...c, score: termScore(c.text, Q.terms) })).filter((c) => c.score >= 0.5 && !items.some((i: any) => i.document_id === c.document_id && i.source_passage === c.text))
      .sort((x, y) => y.score - x.score || String(y.meeting_date).localeCompare(String(x.meeting_date))).slice(0, 15);
  }
  // problèmes récurrents : regroupement des problèmes semblables sur plusieurs documents
  let recurring: any[] = [];
  if (/recurren|repet|persist/.test(norm(v.question))) {
    const probs = items.filter((i: any) => i.kind === 'probleme' || i.kind === 'risque');
    const groups: any[][] = [];
    for (const it of probs) { const g = groups.find((gr) => overlap(gr[0].text, it.text).shared >= 2 && overlap(gr[0].text, it.text).score >= 0.4); if (g) g.push(it); else groups.push([it]); }
    recurring = groups.filter((g) => new Set(g.map((x) => x.document_id)).size >= 2).map((g) => ({ occurrences: g.length, items: g.map((x) => ({ id: x.id, text: x.text, document_id: x.document_id, document_title: x.document_title, meeting_date: x.meeting_date, page: x.page })) }));
    // les passages de chunks mentionnant un problème récurrent complètent la réponse
  }
  await logAccess(req, null, 'recherche', v.question);
  const found = items.length + passages.length + recurring.length;
  res.json({
    question: v.question, interpretation: Q,
    answer: found ? `${items.length} élément(s) et ${passages.length} passage(s) trouvés dans les documents archivés auxquels vous avez accès. Chaque résultat indique le document, la date de réunion et la page.`
      : 'Information non retrouvée dans les documents archivés auxquels vous avez accès. Aucune réponse n’est inventée : reformulez la question ou vérifiez que le compte rendu concerné a bien été archivé.',
    method: 'Recherche par règles (mots-clés, type d’élément, dates, statuts) sur les documents archivés — aucune génération de texte.',
    items: items.slice(0, 40).map((i: any) => ({ id: i.id, kind: i.kind, text: i.text, status: i.status, validation_status: i.validation_status, responsible: i.responsible, due_date: i.due_date, overdue: i.overdue,
      document_id: i.document_id, document_title: i.document_title, meeting_date: i.meeting_date, page: i.page, source_passage: i.source_passage })),
    passages, recurring,
  });
}));
