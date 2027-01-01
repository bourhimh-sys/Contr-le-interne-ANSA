// Store officiel : calculs purs (valorisation CMP et FIFO, répartitions, montants, marges, seuils). Aucune base de données.
import { describe, it, expect } from 'vitest';
import { allocate, enterStock, exitStock, levelFill, margins, nearLimit, partOf, productStatus, saleAmounts, stockState, suggestedQty } from '../src/lib/store-core.js';
import { periodOf, previousPeriod } from '../src/lib/store-stats.js';
import { dependency, revenueStatus } from '../src/lib/kpi-core.js';

const total = (a: number[]) => a.reduce((x, y) => x + y, 0);
describe('Montants et marges', () => {
  it('montant brut = quantité × prix ; net = brut − remises ; remise globale répartie sans perdre un centime', () => {
    const a = saleAmounts([{ qty: 2, unit_price_cents: 25000, discount_cents: 1000 }, { qty: 1, unit_price_cents: 9999 }, { qty: 3, unit_price_cents: 3333 }], 1000);
    expect([a.gross, a.discount, a.net]).toEqual([69998, 2000, 67998]);
    expect(total(a.lines.map((l) => l.share))).toBe(1000); expect(total(a.lines.map((l) => l.net))).toBe(a.net);
  });
  it('taux de marge sur coût et taux de marque sur chiffre d’affaires ; non calculables sans coût ou sans ventes', () => {
    expect(margins(25000, 15000)).toEqual({ margin_cents: 10000, on_cost_pct: 66.67, on_sales_pct: 40 });
    expect(margins(10000, 12500)).toEqual({ margin_cents: -2500, on_cost_pct: -20, on_sales_pct: -25 });
    expect(margins(5000, 0).on_cost_pct).toBeNull(); expect(margins(0, 0).on_sales_pct).toBeNull();
  });
  it('répartitions exactes et reprises successives qui retombent sur le total', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]); expect(allocate(50, [0, 0])).toEqual([0, 0]);
    for (const [t, n] of [[1000, 3], [99999, 7], [1, 4]]) { let done = 0, s = 0; for (const k of [1, n - 2, 1]) { s += partOf(t, done, k, n); done += k; } expect(s).toBe(t); }
  });
});
describe('Valorisation du stock', () => {
  it('CMP : 10 à 100 et 10 à 140 → coût moyen 120 ; la dernière sortie vide exactement la valeur', () => {
    let s: any = { qty: 0, value: 0 }; for (const c of [100000, 140000]) { const r = enterStock(s, 10, c); s = { qty: r.qty, value: r.value }; }
    const r = exitStock('cmp', s, 5, 0); expect([r.cost, r.qty, r.value]).toEqual([60000, 15, 180000]);
    let left: any = { qty: 3, value: 1000 }; let out = 0; for (let i = 0; i < 3; i++) { const x = exitStock('cmp', left, 1, 0); out += x.cost; left = { qty: x.qty, value: x.value }; }
    expect(out).toBe(1000); expect(left).toEqual({ qty: 0, value: 0 });
  });
  it('FIFO : les lots les plus anciens sortent d’abord, à leur propre coût', () => {
    const r = exitStock('fifo', { qty: 20, value: 240000, layers: [{ id: 1, qty: 10, value: 100000 }, { id: 2, qty: 10, value: 140000 }] }, 12, 0);
    expect(r.cost).toBe(100000 + 28000); expect(r.taken).toEqual([{ id: 1, qty: 10, value: 100000 }, { id: 2, qty: 2, value: 28000 }]); expect(r.value).toBe(112000);
  });
  it('sortie forcée puis réapprovisionnement : le coût provisoire est régularisé, la valeur du stock reste juste', () => {
    const a = exitStock('cmp', { qty: 2, value: 20000 }, 5, 9000); expect([a.cost, a.qty, a.value]).toEqual([50000, -3, -30000]);   // 3 unités au coût connu (100)
    const b = enterStock({ qty: a.qty, value: a.value }, 10, 120000); expect([b.qty, b.adjust, b.value]).toEqual([7, 6000, 84000]);  // 7 unités à 120 ; 3 × 20 de régularisation
    expect(a.cost + b.adjust + b.value).toBe(20000 + 120000);                                                                       // rien ne se perd
  });
  it('invariant sur 3 000 opérations aléatoires : entrées = coût des sorties + valeur restante, en CMP et en FIFO', () => {
    for (const method of ['cmp', 'fifo'] as const) {
      let seed = 7; const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n; let s: any = { qty: 0, value: 0, layers: [] }; let inn = 0, out = 0, id = 0;
      for (let i = 0; i < 3000; i++) {
        if (rnd(3) === 0) { const q = 1 + rnd(20), c = rnd(100000); const r = enterStock(s, q, c); inn += c; out += r.adjust; s = { qty: r.qty, value: r.value, layers: r.layer ? [...s.layers, { id: ++id, ...r.layer }] : s.layers }; }
        else { const r = exitStock(method, s, 1 + rnd(8), 500); out += r.cost; const t = new Map(r.taken.map((x) => [x.id, x])); s = { qty: r.qty, value: r.value, layers: s.layers.map((l: any) => ({ ...l, qty: l.qty - (t.get(l.id)?.qty ?? 0), value: l.value - (t.get(l.id)?.value ?? 0) })).filter((l: any) => l.qty > 0) }; }
        if (s.qty === 0) expect(s.value).toBe(0);
        if (method === 'fifo' && s.qty > 0) { expect(total(s.layers.map((l: any) => l.qty))).toBe(s.qty); expect(total(s.layers.map((l: any) => l.value))).toBe(s.value); }
      }
      expect(inn).toBe(out + s.value);
    }
  });
});
describe('Seuils, réapprovisionnement, périodes', () => {
  it('états du stock : négatif, épuisé, au seuil, proche du seuil, suffisant', () => {
    expect([-1, 0, 10, 12, 13].map((q) => stockState(q, 10, 20))).toEqual(['negatif', 'rupture', 'sous_seuil', 'approche', 'ok']);
    expect(nearLimit(2, 20)).toBe(3); expect(nearLimit(10, 0)).toBe(10); expect(stockState(1, null, 20)).toBe('ok');
  });
  it('quantité conseillée : jusqu’au maximum, moins ce qui est déjà commandé ; répartie vers les tailles les plus basses', () => {
    expect(suggestedQty(4, 10, 50, 20)).toBe(26); expect(suggestedQty(4, 10, null, 0)).toBe(16); expect(suggestedQty(60, 10, 50, 0)).toBe(0);
    expect(levelFill([0, 5, 2], 6)).toEqual([4, 0, 2]);
  });
  it('statut affiché d’un produit : « épuisé » se déduit du stock', () => {
    expect([productStatus({ status: 'actif' }, 0), productStatus({ status: 'actif' }, 3), productStatus({ status: 'inactif' }, 3), productStatus({ status: 'actif', archived_at: 'x' }, 0)]).toEqual(['epuise', 'actif', 'inactif', 'archive']);
  });
  it('périodes : jour, semaine du lundi, mois, année, personnalisée ; période précédente comparable', () => {
    expect(periodOf('week', null, null, '2026-11-18')).toEqual({ key: 'week', from: '2026-11-16', to: '2026-11-22' });
    expect(periodOf('month', null, null, '2026-02-10')).toMatchObject({ from: '2026-02-01', to: '2026-02-28' }); expect(periodOf('custom', '2026-03-05', '2026-03-01')).toMatchObject({ from: '2026-03-01', to: '2026-03-05' });
    expect(previousPeriod({ from: '2026-03-01', to: '2026-03-31' })).toEqual({ from: '2026-02-01', to: '2026-02-28' }); expect(previousPeriod({ from: '2026-03-10', to: '2026-03-12' })).toEqual({ from: '2026-03-07', to: '2026-03-09' });
  });
});
describe('Recettes négatives (retours) dans les indicateurs existants', () => {
  it('un retour soldé est « encaissé », jamais « en retard » ; les recettes ordinaires ne changent pas', () => {
    const r = (due: number | null, rec: number, date = '2026-01-01') => revenueStatus({ cancelled: false, due_cents: due, due_date: date, received_cents: rec }, '2026-06-01');
    expect([r(-500, -500), r(-500, -200), r(-500, 0)]).toEqual(['encaissee', 'partiellement_encaissee', 'due']);
    expect([r(500, 500), r(500, 0), r(null, 0)]).toEqual(['encaissee', 'en_retard', 'prevue']);
  });
  it('dépendance aux sources de recettes : une source négative est ignorée', () => {
    expect(dependency([{ source: 'A', cents: 7500 }, { source: 'B', cents: 2500 }, { source: 'Store', cents: -1000 }]).value).toBe(75);
  });
});
