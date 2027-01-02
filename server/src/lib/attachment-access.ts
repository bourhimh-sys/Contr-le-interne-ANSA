// Qui peut ouvrir une pièce jointe par son numéro : l'administrateur toujours ; les autres, seulement s'ils ont accès à TOUTES les opérations
// qui la portent (droit du module et département). Rattacher une pièce ailleurs ne donne donc jamais un accès de plus.
// Les pièces de l'école, des archives, des incidents et du stock ont leur propre adresse, avec leurs règles et leur journal : elles ne s'ouvrent pas ici.
import type { Request } from 'express';
import { q } from '../db/index.js';
import { userCan } from './http.js';
import { assertDepartment, assertTeam, isRestricted } from './scope.js';

type Rule = (req: Request, row: any) => Promise<boolean>;
const within = async (check: Promise<void>) => { try { await check; return true; } catch { return false; } };
const closed: Rule = async () => false;
const money: Rule = async (req, r) => userCan(req, 'finance.read') && within(assertDepartment(req, r.department_id));
const purchase: Rule = async (req) => !isRestricted(req) && (userCan(req, 'finance.read') || userCan(req, 'store.purchase') || userCan(req, 'store.finance.read'));
const sport: Rule = async (req, r) => userCan(req, 'sport.read') && within(assertTeam(req, r.team_id));
const REFS: [string, Rule][] = [
  ['SELECT department_id FROM expenses WHERE attachment_id=$1', money], ['SELECT department_id FROM revenues WHERE attachment_id=$1', money],
  ['SELECT id FROM contracts WHERE attachment_id=$1', async (req) => !isRestricted(req) && userCan(req, 'contracts.read')],
  ['SELECT id FROM actions WHERE attachment_id=$1', async (req) => userCan(req, 'governance.read')],
  ['SELECT c.team_id FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE m.attachment_id=$1', sport], [`SELECT (draft->>'team_id')::int team_id FROM match_sheet_imports WHERE attachment_id=$1`, sport],
  ['SELECT id FROM store_purchase_invoices WHERE attachment_id=$1', purchase], ['SELECT id FROM store_receptions WHERE attachment_id=$1', purchase], ['SELECT order_id FROM store_po_files WHERE attachment_id=$1', purchase],
  ...['school_documents WHERE attachment_id', 'meeting_documents WHERE attachment_id', 'meeting_items WHERE proof_attachment_id', 'risk_incident_files WHERE attachment_id', 'store_inventory_files WHERE attachment_id', 'store_issues WHERE signature_id', 'store_products WHERE photo_id'].map((t) => [`SELECT 1 FROM ${t}=$1`, closed] as [string, Rule]),
];
export async function canOpenAttachment(req: Request, a: { id: number; uploaded_by: number | null }): Promise<boolean> {
  if (req.user!.role === 'admin') return true; let linked = false;
  for (const [sql, rule] of REFS) for (const row of await q<any>(sql, [a.id])) { linked = true; if (!(await rule(req, row))) return false; }
  return linked || a.uploaded_by === req.user!.id;   // pièce déposée mais pas encore rattachée : son auteur seulement
}
