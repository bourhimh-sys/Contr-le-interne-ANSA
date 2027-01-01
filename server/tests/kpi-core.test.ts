// Tests unitaires des formules (cas chiffrés), des valeurs manquantes et des conventions d'écart.
import { describe, it, expect } from 'vitest';
import { ratioPct, quotient, variance, recoveryRate, agingBuckets, dependency, revenueStatus, expenseStatus, matchPoints, sportRecord, monthsBetween, monthEnd, addDays } from '../src/lib/kpi-core.js';
import { parseAmount, parseDate, parseCsv } from '../src/routes/imports.js';

describe('Ratios et valeurs manquantes', () => {
  it('calcule un ratio en % arrondi à 2 décimales', () => {
    expect(ratioPct(1_234_500, 2_000_000)).toMatchObject({ status: 'ok', value: 61.73 });
  });
  it('dénominateur nul => non calculable (et jamais 0 %)', () => {
    const r = ratioPct(5, 0);
    expect(r.status).toBe('non_calculable'); expect(r.value).toBeNull();
  });
  it('donnée manquante => données manquantes, jamais traitée comme zéro', () => {
    expect(ratioPct(null, 100)).toMatchObject({ status: 'donnees_manquantes', value: null });
    expect(ratioPct(100, undefined)).toMatchObject({ status: 'donnees_manquantes', value: null });
    expect(quotient(null, 4).status).toBe('donnees_manquantes');
  });
  it('points par match', () => {
    expect(quotient(8, 6).value).toBe(1.33);
    expect(quotient(8, 0).status).toBe('non_calculable');
  });
});

describe('Convention des écarts', () => {
  it('KPI en % (mode points) : écart = réel − objectif en points', () => {
    const v = variance(68.36, 100, 'points', 'hausse_favorable');
    expect(v.gap_value).toBe(-31.64); expect(v.gap_relative).toBe(-31.64); expect(v.gap_relative_unit).toBe('points'); expect(v.assessment).toBe('defavorable');
  });
  it('baisse favorable : un réel inférieur à l\'objectif est favorable', () => {
    expect(variance(49.3, 65, 'points', 'baisse_favorable').assessment).toBe('favorable');
    expect(variance(70, 65, 'points', 'baisse_favorable').assessment).toBe('defavorable');
  });
  it('mode pourcentage : écart relatif en % de l\'objectif', () => {
    const v = variance(90_000, 120_000, 'pourcentage', 'hausse_favorable');
    expect(v.gap_value).toBe(-30_000); expect(v.gap_relative).toBe(-25); expect(v.gap_relative_unit).toBe('%');
  });
  it('objectif absent ou réel manquant : écart indéterminé', () => {
    expect(variance(null, 100, 'points', 'hausse_favorable').assessment).toBe('indetermine');
    expect(variance(50, null, 'points', 'hausse_favorable').gap_value).toBeNull();
  });
  it('objectif nul en mode pourcentage : pas de division par zéro', () => {
    expect(variance(10, 0, 'pourcentage', 'baisse_favorable').gap_relative).toBeNull();
  });
});

describe('KPI F6 — recouvrement sans double comptage', () => {
  it('plafonne les encaissements au reste dû d\'ouverture et ignore les créances soldées', () => {
    const r = recoveryRate([
      { due_cents: 100_000, received_before: 40_000, received_during: 60_000 },   // reste 60 000, encaissé 60 000
      { due_cents: 50_000, received_before: 0, received_during: 80_000 },        // trop-perçu plafonné à 50 000
      { due_cents: 30_000, received_before: 30_000, received_during: 0 },        // soldée avant : exclue
      { due_cents: 20_000, received_before: 0, received_during: 0 },             // rien encaissé
    ]);
    // Ouverture = 60 000 + 50 000 + 20 000 = 130 000 ; recouvré = 60 000 + 50 000 = 110 000 => 84,62 %
    expect(r.value).toBe(84.62); expect(r.details).toMatchObject({ creances_concernees: 3, a_recouvrer_ouverture_cents: 130_000, recouvre_cents: 110_000 });
  });
  it('aucune créance échue en début de période => non calculable', () => {
    expect(recoveryRate([]).status).toBe('non_calculable');
  });
});

describe('KPI F7 — ancienneté des dettes', () => {
  it('ventile par tranche et compte les créanciers distincts', () => {
    const a = agingBuckets([
      { outstanding_cents: 10_000, due_date: '2026-10-10', third_party: 'A' },
      { outstanding_cents: 20_000, due_date: '2026-09-01', third_party: 'B' },
      { outstanding_cents: 5_000, due_date: '2026-06-01', third_party: 'A' },
      { outstanding_cents: 0, due_date: '2026-06-01', third_party: 'C' },
    ], '2026-10-16');
    expect(a.total_cents).toBe(35_000); expect(a.creditors).toBe(2);
    expect(a.buckets).toEqual({ '0-30': 10_000, '31-60': 20_000, '61-90': 0, '>90': 5_000 });
  });
});

describe('KPI F8 — dépendance', () => {
  it('part de la principale source', () => {
    const r = dependency([{ source: 'Subventions', cents: 600 }, { source: 'Sponsoring', cents: 300 }, { source: 'Billetterie', cents: 100 }]);
    expect(r.value).toBe(60); expect(r.details!.principale_source).toBe('Subventions');
  });
  it('aucune recette => données manquantes', () => { expect(dependency([]).status).toBe('donnees_manquantes'); });
});

describe('Statuts des opérations', () => {
  const t = '2026-10-16';
  it('distingue recette prévue, due, partielle, encaissée, en retard, annulée', () => {
    expect(revenueStatus({ cancelled: false, due_cents: null, due_date: null, received_cents: 0 }, t)).toBe('prevue');
    expect(revenueStatus({ cancelled: false, due_cents: 1000, due_date: '2026-11-01', received_cents: 0 }, t)).toBe('due');
    expect(revenueStatus({ cancelled: false, due_cents: 1000, due_date: '2026-11-01', received_cents: 400 }, t)).toBe('partiellement_encaissee');
    expect(revenueStatus({ cancelled: false, due_cents: 1000, due_date: '2026-10-01', received_cents: 400 }, t)).toBe('en_retard');
    expect(revenueStatus({ cancelled: false, due_cents: 1000, due_date: '2026-10-01', received_cents: 1000 }, t)).toBe('encaissee');
    expect(revenueStatus({ cancelled: true, due_cents: 1000, due_date: null, received_cents: 0 }, t)).toBe('annulee');
  });
  it('distingue engagement, facture, paiement partiel, échu', () => {
    expect(expenseStatus({ cancelled: false, invoiced_cents: null, due_date: null, paid_cents: 0 }, t)).toBe('engagee');
    expect(expenseStatus({ cancelled: false, invoiced_cents: null, due_date: null, paid_cents: 100 }, t)).toBe('acompte_verse');
    expect(expenseStatus({ cancelled: false, invoiced_cents: 500, due_date: '2026-11-01', paid_cents: 0 }, t)).toBe('a_payer');
    expect(expenseStatus({ cancelled: false, invoiced_cents: 500, due_date: '2026-11-01', paid_cents: 100 }, t)).toBe('partiellement_payee');
    expect(expenseStatus({ cancelled: false, invoiced_cents: 500, due_date: '2026-10-01', paid_cents: 100 }, t)).toBe('echue_impayee');
    expect(expenseStatus({ cancelled: false, invoiced_cents: 500, due_date: '2026-10-01', paid_cents: 500 }, t)).toBe('payee');
  });
});

describe('Utilitaires', () => {
  it('barème de points paramétrable', () => {
    expect(matchPoints(2, 1)).toBe(3); expect(matchPoints(1, 1)).toBe(1); expect(matchPoints(0, 2)).toBe(0);
    expect(matchPoints(10, 2)).toBe(3); expect(matchPoints('10', '2')).toBe(3);            // scores comparés comme nombres
    expect(matchPoints(null, 1)).toBeNull();
    // 2 victoires, 0 nul, 0 défaite = 6 points (cas signalé) ; un même match n'est jamais compté deux fois
    const m = (id: number, d: string, o: string, gf: number, ga: number) => ({ id, match_date: d, opponent: o, team_id: 1, goals_for: gf, goals_against: ga });
    expect(sportRecord([m(1, '2026-10-10', 'CASS', 1, 0), m(2, '2026-10-17', 'ARSB', 2, 1)])).toMatchObject({ matchs: 2, victoires: 2, nuls: 0, defaites: 0, points: 6 });
    expect(sportRecord([m(1, '2026-10-10', 'CASS', 1, 0), m(1, '2026-10-10', 'CASS', 1, 0)])).toMatchObject({ matchs: 1, points: 3 });
    expect(sportRecord([m(1, '2026-10-10', 'CASS', 1, 0), m(2, '2026-10-10', 'cass ', 1, 0)]).doublons_probables).toBe(1);
    expect(sportRecord([m(1, 'a', 'A', 3, 0), m(2, 'b', 'B', 1, 1), m(3, 'c', 'C', 0, 2), m(4, 'd', 'D', 2, 2)])).toMatchObject({ victoires: 1, nuls: 2, defaites: 1, points: 5 });
  });
  it('mois d\'une saison et fins de mois', () => {
    expect(monthsBetween('2026-07-01', '2027-06-30')).toHaveLength(12);
    expect(monthEnd('2028-02-10')).toBe('2028-02-29'); expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('lecture des montants et dates des fichiers importés', () => {
    expect(parseAmount('12 500,50')).toBe(1_250_050); expect(parseAmount('1.234.567,89')).toBe(123_456_789); expect(parseAmount('1234.5')).toBe(123_450);
    expect(parseAmount('')).toBeNull(); expect(Number.isNaN(parseAmount('abc'))).toBe(true); expect(Number.isNaN(parseAmount('-50'))).toBe(true); expect(parseAmount('-50', true)).toBe(-5000);
    expect(parseDate('05/09/2026')).toBe('2026-09-05'); expect(parseDate('2026-09-05')).toBe('2026-09-05'); expect(parseDate('31/02/2026')).toBeNull(); expect(parseDate('09-2026')).toBeNull();
  });
  it('analyse CSV avec séparateur ; et guillemets', () => {
    expect(parseCsv('a;b\r\n"x;y";"il dit ""oui"""\n')).toEqual([['a', 'b'], ['x;y', 'il dit "oui"']]);
  });
});
