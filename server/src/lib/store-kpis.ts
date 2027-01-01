// Indicateurs du Store dans la bibliothèque du club (M1 à M4). Absents tant que le Store n'est pas initialisé.
import { one } from '../db/index.js';
import { missing, notComputable, ok, type KpiResult } from './kpi-core.js';
import { figures, profitability, stockAt } from './store-stats.js';

export async function storeKpis(clubId: number, p: { start: string; end: string }, asOf: string, departmentId?: number | null): Promise<Record<string, KpiResult>> {
  const st = await one<any>('SELECT department_id, (SELECT MIN(move_date) FROM store_moves WHERE club_id=$1) first FROM store_settings WHERE club_id=$1', [clubId]);
  const all = (r: KpiResult) => ({ M1: r, M2: r, M3: r, M4: r });
  if (!st) return {};
  if (departmentId && departmentId !== st.department_id) return all(missing('Indicateur du Store : choisissez le département « Store officiel ».'));
  if (!st.first || st.first > p.end) return all(missing('Le Store n’avait pas encore d’activité sur cette période.'));
  const f = { clubId, from: p.start, to: p.end }; const s = (await figures(f))[0]; const pnl = await profitability(f); const stock = await stockAt({ clubId }, asOf);
  return { M1: ok(s.net), M2: s.on_sales_pct == null ? notComputable('Aucun chiffre d’affaires net sur la période.') : ok(s.on_sales_pct), M3: ok(pnl.net_result_cents!), M4: ok(stock.value) };
}
