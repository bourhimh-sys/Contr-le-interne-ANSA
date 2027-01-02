// États PDF à la demande : l'utilisateur coche les états voulus ; chacun est calculé avec ses propres droits et son périmètre
// (département, équipes, catégories). Aucune donnée n'est inventée : un état sans donnée l'indique explicitement.
import type { Request } from 'express';
import { q, one } from '../db/index.js';
import { userCan, HttpError } from './http.js';
import { scopeOf, maskBoard, type DeptScope } from './scope.js';
import { kpiBoard, budgetVsActual, treasuryAt } from './kpi.js';
import { matchPoints, matchResult, monthStart, todayCasablanca } from './kpi-core.js';
import { REV_SELECT, withRevStatus, EXP_SELECT, withExpStatus } from '../routes/finance.js';
import { schoolDashboard } from '../routes/school.js';
import { chargeBalanceSql, DOC_TYPES } from './school.js';
import { madPdf as mad, numPdf as num, dfrPdf as dfr, type Pdf } from './pdf.js';
import { renderSections, buildReport, STORE_REPORTS } from './store-reports.js';
import { loadRisks, riskSettings, kriBoard, levelOf, score, STATUSES as RSTATUS, STRATEGIES, LEVELS, SEVERITIES, KRI_STATUS, PROBABILITY, IMPACT } from './risks.js';

export interface EtatParams { products?: { id: number; name: string }[]; supplier?: { id: number; name: string } | null;
  req: Request; clubId: number; from: string; to: string;
  season: { id: number; label: string; start_date: string; end_date: string };
  departmentId: number | null; departmentName: string | null; teamId: number | null; youthCategoryId: number | null;
  scope: DeptScope | null;
}
interface Etat { key: string; group: string; label: string; description: string; perms: string[]; clubWide?: boolean; school?: boolean; store?: boolean; render: (pdf: Pdf, p: EtatParams) => Promise<void> }

const S: Record<string, string> = {
  prevue: 'Prévue', due: 'Due', partiellement_encaissee: 'Part. encaissée', encaissee: 'Encaissée', en_retard: 'En retard', annulee: 'Annulée',
  engagee: 'Engagée', acompte_verse: 'Acompte versé', a_payer: 'À payer', partiellement_payee: 'Part. payée', payee: 'Payée', echue_impayee: 'Échue impayée',
  ouverte: 'Ouverte', en_cours: 'En cours', resolue: 'Résolue', ignoree: 'Sans suite', planifiee: 'Planifiée', realisee: 'Réalisée', abandonnee: 'Abandonnée',
  haute: 'Haute', moyenne: 'Moyenne', basse: 'Basse', dossier_en_cours: 'Dossier en cours', complet: 'Dossier complet', actif: 'Actif', suspendu: 'Suspendu', termine: 'Terminé',
  victoire: 'Victoire', nul: 'Nul', defaite: 'Défaite',
};
const st = (k: any) => (k == null ? '—' : S[k] ?? String(k));
const sum = (rows: any[], f: (r: any) => any) => rows.reduce((a, r) => a + Number(f(r) ?? 0), 0);
const period = (p: EtatParams) => `Du ${dfr(p.from)} au ${dfr(p.to)}${p.departmentName ? ` · département ${p.departmentName}` : ''}`;

/** Filtre département des opérations financières : département choisi, sinon périmètre de l'utilisateur limité. */
function depFilter(col: string, p: EtatParams, prm: any[]) {
  if (p.departmentId) { prm.push(p.departmentId); return ` AND ${col}=$${prm.length}`; }
  if (p.scope) { prm.push(p.scope.deps); return ` AND ${col} = ANY($${prm.length}::int[])`; }
  return '';
}
function teamFilter(col: string, p: EtatParams, prm: any[]) {
  let w = '';
  if (p.teamId) { prm.push(p.teamId); w += ` AND ${col}=$${prm.length}`; }
  if (p.scope) { prm.push(p.scope.teams); w += ` AND ${col} = ANY($${prm.length}::int[])`; }
  return w;
}
function catFilter(col: string, p: EtatParams, prm: any[]) {
  let w = '';
  if (p.youthCategoryId) { prm.push(p.youthCategoryId); w += ` AND ${col}=$${prm.length}`; }
  if (p.scope) { prm.push(p.scope.cats); w += ` AND ${col} = ANY($${prm.length}::int[])`; }
  return w;
}
const ageBucket = (due: string | null, asOf: string) => {
  if (!due || due >= asOf) return 'Non échu';
  const d = Math.round((Date.parse(asOf) - Date.parse(due)) / 86400000);
  return d <= 30 ? '1 à 30 j' : d <= 60 ? '31 à 60 j' : d <= 90 ? '61 à 90 j' : 'Plus de 90 j';
};
const BUCKETS = ['Non échu', '1 à 30 j', '31 à 60 j', '61 à 90 j', 'Plus de 90 j'];

export const ETATS: Etat[] = [
  // ------------------------------------------------------------ Finances
  {
    key: 'recettes', group: 'Finances', label: 'Journal des recettes', perms: ['finance.read'],
    description: 'Recettes de la période (date d’opération) : prévu, dû, encaissé, reste et statut, avec totaux.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.from, p.to];
      const rows = (await q(`${REV_SELECT} WHERE r.club_id=$1 AND r.op_date BETWEEN $2 AND $3${depFilter('r.department_id', p, prm)} ORDER BY r.op_date, r.id`, prm)).map(withRevStatus);
      const live = rows.filter((r: any) => !r.cancelled);
      pdf.title('Journal des recettes', period(p));
      pdf.cards([['Recettes prévues', mad(sum(live, (r) => r.planned_cents))], ['Montants dus (constatés)', mad(sum(live, (r) => r.due_cents))], ['Encaissé', mad(sum(live, (r) => r.received_cents))], ['Reste à encaisser', mad(sum(live, (r) => r.remaining_cents))]]);
      pdf.table([{ h: 'Date', w: 1 }, { h: 'Référence', w: 1 }, { h: 'Catégorie', w: 1.4 }, { h: 'Tiers', w: 1.3 }, { h: 'Dépt', w: 1.1 }, { h: 'Dû', w: 1, align: 'right' }, { h: 'Encaissé', w: 1, align: 'right' }, { h: 'Reste', w: 1, align: 'right' }, { h: 'Statut', w: 0.9 }],
        rows.map((r: any) => [dfr(r.op_date), r.reference, r.category_name, r.third_party_name, r.department_name, r.due_cents == null ? '—' : mad(r.due_cents), mad(r.received_cents), r.remaining_cents == null ? '—' : mad(r.remaining_cents), st(r.status)]),
        { total: ['', 'Total', `${live.length} recette(s)`, '', '', mad(sum(live, (r) => r.due_cents)), mad(sum(live, (r) => r.received_cents)), mad(sum(live, (r) => r.remaining_cents)), ''] });
      pdf.note('Les recettes annulées figurent dans la liste mais sont exclues des totaux. Une recette seulement prévue (sans montant dû) n’est pas une créance.');
    },
  },
  {
    key: 'depenses', group: 'Finances', label: 'Journal des dépenses', perms: ['finance.read'],
    description: 'Dépenses engagées sur la période : engagé, facturé, payé, reste à payer et statut, avec totaux.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.from, p.to];
      const rows = (await q(`${EXP_SELECT} WHERE e.club_id=$1 AND e.commitment_date BETWEEN $2 AND $3${depFilter('e.department_id', p, prm)} ORDER BY e.commitment_date, e.id`, prm)).map(withExpStatus);
      const live = rows.filter((r: any) => !r.cancelled);
      pdf.title('Journal des dépenses', period(p));
      pdf.cards([['Engagé', mad(sum(live, (r) => r.committed_cents))], ['Facturé', mad(sum(live, (r) => r.invoiced_cents))], ['Payé', mad(sum(live, (r) => r.paid_cents))], ['Reste à payer', mad(sum(live, (r) => r.remaining_cents))]]);
      pdf.table([{ h: 'Date', w: 1 }, { h: 'Référence', w: 1 }, { h: 'Catégorie', w: 1.4 }, { h: 'Fournisseur', w: 1.3 }, { h: 'Dépt', w: 1.1 }, { h: 'Engagé', w: 1, align: 'right' }, { h: 'Facturé', w: 1, align: 'right' }, { h: 'Payé', w: 1, align: 'right' }, { h: 'Statut', w: 0.9 }],
        rows.map((r: any) => [dfr(r.commitment_date), r.reference, r.category_name, r.third_party_name, r.department_name, mad(r.committed_cents), r.invoiced_cents == null ? '—' : mad(r.invoiced_cents), mad(r.paid_cents), st(r.status)]),
        { total: ['', 'Total', `${live.length} dépense(s)`, '', '', mad(sum(live, (r) => r.committed_cents)), mad(sum(live, (r) => r.invoiced_cents)), mad(sum(live, (r) => r.paid_cents)), ''] });
      pdf.note('Les dépenses annulées figurent dans la liste mais sont exclues des totaux.');
    },
  },
  {
    key: 'creances', group: 'Finances', label: 'Créances à recouvrer (balance âgée)', perms: ['finance.read'],
    description: 'Restes à encaisser à la date de fin, classés par ancienneté d’échéance.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.to];
      const rows = await q<any>(`SELECT r.reference, r.op_date, r.due_date, r.due_cents, c.name category_name, tp.name tiers, d.name department_name,
          r.due_cents - COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id AND x.receipt_date<=$2),0) rest
        FROM revenues r JOIN categories c ON c.id=r.category_id LEFT JOIN third_parties tp ON tp.id=r.third_party_id LEFT JOIN departments d ON d.id=r.department_id
        WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.op_date<=$2${depFilter('r.department_id', p, prm)} ORDER BY r.due_date NULLS LAST, r.id`, prm);
      const open = rows.filter((r) => Number(r.rest) > 0);
      pdf.title('Créances à recouvrer', `Situation au ${dfr(p.to)}${p.departmentName ? ` · département ${p.departmentName}` : ''}`);
      const by = BUCKETS.map((b) => [b, mad(sum(open.filter((r) => ageBucket(r.due_date, p.to) === b), (r) => r.rest))] as [string, string]);
      pdf.cards([['Total à recouvrer', mad(sum(open, (r) => r.rest))], ...by]);
      pdf.table([{ h: 'Référence', w: 1 }, { h: 'Tiers', w: 1.6 }, { h: 'Catégorie', w: 1.5 }, { h: 'Échéance', w: 0.8 }, { h: 'Ancienneté', w: 0.9 }, { h: 'Dû', w: 1, align: 'right' }, { h: 'Reste', w: 1, align: 'right' }],
        open.map((r) => [r.reference, r.tiers, r.category_name, dfr(r.due_date), ageBucket(r.due_date, p.to), mad(r.due_cents), mad(r.rest)]),
        { total: ['Total', `${open.length} créance(s)`, '', '', '', mad(sum(open, (r) => r.due_cents)), mad(sum(open, (r) => r.rest))], empty: 'Aucune créance restant à recouvrer à cette date.' });
    },
  },
  {
    key: 'dettes', group: 'Finances', label: 'Dettes fournisseurs (balance âgée)', perms: ['finance.read'],
    description: 'Restes à payer sur dépenses facturées à la date de fin, par ancienneté d’échéance.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.to];
      const rows = await q<any>(`SELECT e.reference, e.invoice_date, e.due_date, e.invoiced_cents, c.name category_name, tp.name tiers,
          e.invoiced_cents - COALESCE((SELECT SUM(amount_cents) FROM expense_payments x WHERE x.expense_id=e.id AND x.payment_date<=$2),0) rest
        FROM expenses e JOIN categories c ON c.id=e.category_id LEFT JOIN third_parties tp ON tp.id=e.third_party_id
        WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NOT NULL AND COALESCE(e.invoice_date, e.commitment_date)<=$2${depFilter('e.department_id', p, prm)} ORDER BY e.due_date NULLS LAST, e.id`, prm);
      const open = rows.filter((r) => Number(r.rest) > 0);
      pdf.title('Dettes fournisseurs', `Situation au ${dfr(p.to)}${p.departmentName ? ` · département ${p.departmentName}` : ''}`);
      pdf.cards([['Total à payer', mad(sum(open, (r) => r.rest))], ...BUCKETS.map((b) => [b, mad(sum(open.filter((r) => ageBucket(r.due_date, p.to) === b), (r) => r.rest))] as [string, string])]);
      pdf.table([{ h: 'Référence', w: 1 }, { h: 'Fournisseur', w: 1.6 }, { h: 'Catégorie', w: 1.5 }, { h: 'Échéance', w: 0.8 }, { h: 'Ancienneté', w: 0.9 }, { h: 'Facturé', w: 1, align: 'right' }, { h: 'Reste', w: 1, align: 'right' }],
        open.map((r) => [r.reference, r.tiers, r.category_name, dfr(r.due_date), ageBucket(r.due_date, p.to), mad(r.invoiced_cents), mad(r.rest)]),
        { total: ['Total', `${open.length} dette(s)`, '', '', '', mad(sum(open, (r) => r.invoiced_cents)), mad(sum(open, (r) => r.rest))], empty: 'Aucune dette restant à payer à cette date.' });
    },
  },
  {
    key: 'tresorerie', group: 'Finances', label: 'Situation de trésorerie', perms: ['finance.read'], clubWide: true,
    description: 'Soldes de chaque banque et caisse à la date de fin, encaissements et décaissements de la période.',
    async render(pdf, p) {
      const acc = await treasuryAt(p.clubId, p.to);
      const flows = await q<any>(`SELECT a.id,
          (SELECT COALESCE(SUM(rr.amount_cents),0) FROM revenue_receipts rr JOIN revenues r ON r.id=rr.revenue_id WHERE rr.account_id=a.id AND NOT r.cancelled AND rr.receipt_date BETWEEN $2 AND $3)::bigint enc,
          (SELECT COALESCE(SUM(ep.amount_cents),0) FROM expense_payments ep JOIN expenses e ON e.id=ep.expense_id WHERE ep.account_id=a.id AND NOT e.cancelled AND ep.payment_date BETWEEN $2 AND $3)::bigint dec
        FROM bank_accounts a WHERE a.club_id=$1`, [p.clubId, p.from, p.to]);
      const f = new Map(flows.map((x) => [x.id, x]));
      pdf.title('Situation de trésorerie', `Soldes au ${dfr(p.to)} · flux du ${dfr(p.from)} au ${dfr(p.to)}`);
      if (!acc.length) { pdf.missing('Données manquantes : aucun compte bancaire ou de caisse paramétré à cette date.'); return; }
      pdf.cards([['Solde comptable total', mad(sum(acc, (a) => a.book_balance))], ['Disponible', mad(sum(acc, (a) => a.available))], ['Encaissé sur la période', mad(sum(flows, (x) => x.enc))], ['Décaissé sur la période', mad(sum(flows, (x) => x.dec))]]);
      pdf.table([{ h: 'Compte', w: 1.8 }, { h: 'Encaissé période', w: 1.1, align: 'right' }, { h: 'Décaissé période', w: 1.1, align: 'right' }, { h: 'Solde comptable', w: 1.1, align: 'right' }, { h: 'Solde relevé', w: 1.1, align: 'right' }, { h: 'Indisponible', w: 1, align: 'right' }, { h: 'Disponible', w: 1.1, align: 'right' }],
        acc.map((a: any) => [`${a.name} (${a.type})`, mad(f.get(a.id)?.enc), mad(f.get(a.id)?.dec), mad(a.book_balance), a.statement_balance == null ? 'Aucun relevé' : mad(a.statement_balance), mad(a.restricted), mad(a.available)]),
        { total: ['Total', mad(sum(flows, (x) => x.enc)), mad(sum(flows, (x) => x.dec)), mad(sum(acc, (a) => a.book_balance)), '', mad(sum(acc, (a) => a.restricted)), mad(sum(acc, (a) => a.available))] });
      const gaps = acc.filter((a: any) => a.reconciliation_gap);
      if (gaps.length) pdf.note(`Écart entre solde comptable et relevé : ${gaps.map((a: any) => `${a.name} ${mad(a.reconciliation_gap)}`).join(' ; ')}. Le rapprochement bancaire est à faire.`);
    },
  },
  {
    key: 'budget', group: 'Finances', label: 'Budget / réalisé', perms: ['finance.read'],
    description: 'Budget approuvé de la saison comparé au réalisé de la période, par catégorie.',
    async render(pdf, p) {
      const rows = await budgetVsActual({ clubId: p.clubId, seasonId: p.season.id, departmentId: p.departmentId ?? (p.scope ? p.scope.deps[0] : null) } as any, { start: p.from, end: p.to });
      const shown = rows.filter((b: any) => b.budget != null || Number(b.realise));
      pdf.title('Budget / réalisé', `${period(p)} · saison ${p.season.label}`);
      if (!rows.some((b: any) => b.budget != null)) pdf.missing('Données manquantes : aucun budget approuvé pour cette saison et cette période.');
      for (const kind of ['recette', 'depense']) {
        const part = shown.filter((b: any) => b.kind === kind);
        pdf.section(kind === 'recette' ? 'Recettes (réalisé = encaissé)' : 'Dépenses (réalisé = comptabilisé)');
        pdf.table([{ h: 'Catégorie', w: 2.4 }, { h: 'Budget', w: 1.1, align: 'right' }, { h: 'Réalisé', w: 1.1, align: 'right' }, { h: 'Écart', w: 1.1, align: 'right' }, { h: 'Taux', w: 0.6, align: 'right' }],
          part.map((b: any) => [b.name, b.budget == null ? 'Non budgété' : mad(b.budget), mad(b.realise), b.ecart == null ? '—' : mad(b.ecart), b.taux == null ? '—' : num(b.taux, '%')]),
          { total: ['Total', mad(sum(part, (b) => b.budget)), mad(sum(part, (b) => b.realise)), mad(sum(part.filter((b: any) => b.budget != null), (b) => b.ecart)), ''] });
      }
      pdf.note('Écart = réalisé − budget. Pour une recette, un écart négatif est défavorable ; pour une dépense, un écart positif est défavorable.');
    },
  },
  {
    key: 'resultat', group: 'Finances', label: 'Compte de résultat par département', perms: ['finance.read'],
    description: 'Produits constatés et charges comptabilisées de la période, par département et par catégorie.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.from, p.to]; const dr = depFilter('r.department_id', p, prm);
      const prod = await q<any>(`SELECT COALESCE(d.name,'Sans département') dep, c.name cat, SUM(r.due_cents)::bigint m FROM revenues r JOIN categories c ON c.id=r.category_id LEFT JOIN departments d ON d.id=r.department_id
        WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.op_date BETWEEN $2 AND $3${dr} GROUP BY 1,2 ORDER BY 1,2`, prm);
      const prm2: any[] = [p.clubId, p.from, p.to]; const de = depFilter('e.department_id', p, prm2);
      const chg = await q<any>(`SELECT COALESCE(d.name,'Sans département') dep, c.name cat, SUM(e.invoiced_cents)::bigint m FROM expenses e JOIN categories c ON c.id=e.category_id LEFT JOIN departments d ON d.id=e.department_id
        WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NOT NULL AND e.invoice_date BETWEEN $2 AND $3${de} GROUP BY 1,2 ORDER BY 1,2`, prm2);
      pdf.title('Compte de résultat par département', period(p));
      if (!prod.length && !chg.length) { pdf.missing('Données manquantes : aucune recette constatée ni dépense comptabilisée sur la période.'); return; }
      const deps = Array.from(new Set([...prod.map((x) => x.dep), ...chg.map((x) => x.dep)])).sort();
      pdf.table([{ h: 'Département', w: 2 }, { h: 'Produits', w: 1.2, align: 'right' }, { h: 'Charges', w: 1.2, align: 'right' }, { h: 'Résultat', w: 1.2, align: 'right' }],
        deps.map((d) => { const a = sum(prod.filter((x) => x.dep === d), (x) => x.m), b = sum(chg.filter((x) => x.dep === d), (x) => x.m); return [d, mad(a), mad(b), mad(a - b)]; }),
        { total: ['Total', mad(sum(prod, (x) => x.m)), mad(sum(chg, (x) => x.m)), mad(sum(prod, (x) => x.m) - sum(chg, (x) => x.m))] });
      for (const d of deps) {
        pdf.section(d);
        const lines = [...prod.filter((x) => x.dep === d).map((x) => ['Produit', x.cat, mad(x.m)]), ...chg.filter((x) => x.dep === d).map((x) => ['Charge', x.cat, mad(x.m)])];
        pdf.table([{ h: 'Nature', w: 0.8 }, { h: 'Catégorie', w: 3 }, { h: 'Montant', w: 1.2, align: 'right' }], lines);
      }
      pdf.note('Méthode : produits = montants dus des recettes non annulées dont la date d’opération est dans la période (les recettes seulement prévues sont exclues) ; charges = montants facturés des dépenses non annulées dont la date de facture est dans la période. Résultat = produits − charges. Les encaissements et paiements n’entrent pas dans ce calcul.');
    },
  },
  // ------------------------------------------------------------ Pilotage
  {
    key: 'kpi', group: 'Pilotage', label: 'Tableau des indicateurs (KPI)', perms: ['kpi.read'],
    description: 'Indicateurs du mois de fin de période et cumul de la saison, objectifs et écarts.',
    async render(pdf, p) {
      const month = monthStart(p.to);
      const b0 = await kpiBoard({ clubId: p.clubId, seasonId: p.season.id, departmentId: p.departmentId ?? (p.scope ? p.scope.deps[0] : null) } as any, month, { teamId: p.teamId ?? (p.scope ? p.scope.teams[0] ?? -1 : null) });
      const board: any = p.scope ? maskBoard(b0) : b0;
      pdf.title('Tableau des indicateurs', `Mois de ${new Date(month + 'T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })} · cumul saison ${p.season.label}`);
      const v = (it: any, w: 'mensuel' | 'cumul') => { const r = it[w]; if (!r || r.status !== 'ok') return r?.status === 'non_calculable' ? 'Non calculable' : r?.status === 'non_disponible' ? 'Non disponible' : 'Données manquantes'; return it.definition.unit === 'MAD' ? mad(r.value) : num(r.display, it.definition.unit); };
      for (const [fam, title] of [['financier', 'Indicateurs financiers'], ['sportif', 'Indicateurs sportifs'], ['formation', 'Formation'], ['gouvernance', 'Gouvernance']]) {
        const items = board.items.filter((i: any) => i.definition.family === fam); if (!items.length) continue;
        pdf.section(title);
        pdf.table([{ h: 'Indicateur', w: 2.6 }, { h: 'Mois', w: 1.1, align: 'right' }, { h: 'Cumul', w: 1.1, align: 'right' }, { h: 'Objectif', w: 0.9, align: 'right' }, { h: 'Lecture', w: 0.9 }],
          items.map((it: any) => [`${it.definition.code} · ${it.definition.name}`, v(it, 'mensuel'), v(it, 'cumul'), it.target ? num(it.target.value, it.definition.unit) : 'Non fixé', ({ favorable: 'Favorable', defavorable: 'Défavorable', conforme: 'Conforme' } as any)[it.variance?.assessment] ?? '—']));
      }
      pdf.note('« Données manquantes » : la valeur ne peut pas être calculée avec les données saisies ; elle n’est jamais remplacée par zéro.');
    },
  },
  {
    key: 'alertes', group: 'Pilotage', label: 'Alertes', perms: ['alerts.read'], clubWide: true,
    description: 'Alertes en cours et alertes détectées sur la période, par priorité.',
    async render(pdf, p) {
      const rows = await q<any>(`SELECT priority, reason, status, due_date, detected_at, action FROM alerts WHERE club_id=$1 AND (status IN ('ouverte','en_cours') OR detected_at::date BETWEEN $2 AND $3)
        ORDER BY CASE priority WHEN 'haute' THEN 0 WHEN 'moyenne' THEN 1 ELSE 2 END, detected_at DESC`, [p.clubId, p.from, p.to]);
      pdf.title('Alertes', period(p));
      pdf.table([{ h: 'Priorité', w: 0.7 }, { h: 'Détectée', w: 0.8 }, { h: 'Motif', w: 3.6 }, { h: 'Statut', w: 0.8 }, { h: 'Échéance', w: 0.8 }],
        rows.map((a) => [st(a.priority), dfr(a.detected_at), a.reason + (a.action ? `\nAction : ${a.action}` : ''), st(a.status), dfr(a.due_date)]), { empty: 'Aucune alerte.' });
    },
  },
  {
    key: 'actions', group: 'Pilotage', label: 'Plan d’action', perms: ['governance.read'], clubWide: true,
    description: 'Actions en cours, en retard ou réalisées sur la période.',
    async render(pdf, p) {
      const rows = await q<any>(`SELECT title, responsible, decision_date, due_date, status, expected_result, actual_result, budget_cents FROM actions WHERE club_id=$1
        AND (status IN ('planifiee','en_cours') OR due_date BETWEEN $2 AND $3 OR decision_date BETWEEN $2 AND $3) ORDER BY due_date`, [p.clubId, p.from, p.to]);
      const today = todayCasablanca();
      pdf.title('Plan d’action', period(p));
      pdf.cards([['Actions', String(rows.length)], ['En retard', String(rows.filter((a) => ['planifiee', 'en_cours'].includes(a.status) && a.due_date < today).length)], ['Réalisées', String(rows.filter((a) => a.status === 'realisee').length)]]);
      pdf.table([{ h: 'Action', w: 2.6 }, { h: 'Responsable', w: 1.2 }, { h: 'Échéance', w: 0.8 }, { h: 'Statut', w: 0.8 }, { h: 'Résultat attendu / constaté', w: 2 }],
        rows.map((a) => [a.title, a.responsible, dfr(a.due_date) + (['planifiee', 'en_cours'].includes(a.status) && a.due_date < today ? ' (retard)' : ''), st(a.status), [a.expected_result, a.actual_result].filter(Boolean).join(' → ') || '—']), { empty: 'Aucune action.' });
    },
  },
  // ------------------------------------------------------------ Sport
  {
    key: 'matchs', group: 'Sport', label: 'Résultats des matchs', perms: ['sport.read'],
    description: 'Matchs de la période par équipe : score, résultat, points (victoire 3, nul 1, défaite 0) et bilan.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.from, p.to];
      const rows = await q<any>(`SELECT m.*, c.name competition_name, t.name team_name FROM matches m JOIN competitions c ON c.id=m.competition_id JOIN teams t ON t.id=c.team_id
        WHERE c.club_id=$1 AND m.match_date BETWEEN $2 AND $3${teamFilter('c.team_id', p, prm)} ORDER BY t.name, m.match_date, m.id`, prm);
      pdf.title('Résultats des matchs', `Du ${dfr(p.from)} au ${dfr(p.to)}`);
      const teams = Array.from(new Set(rows.map((m) => m.team_name)));
      if (!teams.length) { pdf.missing('Aucun match enregistré sur la période.'); return; }
      for (const t of teams) {
        const ms = rows.filter((m) => m.team_name === t); const played = ms.filter((m) => m.goals_for != null);
        const r = (k: string) => played.filter((m) => matchResult(m.goals_for, m.goals_against) === k).length;
        pdf.section(t);
        pdf.cards([['Matchs joués', String(played.length)], ['V / N / D', `${r('V')} / ${r('N')} / ${r('D')}`], ['Points', String(sum(played, (m) => matchPoints(m.goals_for, m.goals_against)))], ['Buts pour / contre', `${sum(played, (m) => m.goals_for)} / ${sum(played, (m) => m.goals_against)}`]]);
        pdf.table([{ h: 'Date', w: 0.8 }, { h: 'Compétition', w: 1.6 }, { h: 'Journée', w: 0.7 }, { h: 'Adversaire', w: 1.8 }, { h: 'Lieu', w: 0.7 }, { h: 'Score', w: 0.6, align: 'center' }, { h: 'Résultat', w: 0.8 }, { h: 'Pts', w: 0.4, align: 'right' }],
          ms.map((m) => [dfr(m.match_date), m.competition_name, m.round ?? '—', m.opponent, m.home ? 'Domicile' : 'Extérieur', m.goals_for == null ? 'à jouer' : `${m.goals_for} - ${m.goals_against}`, m.goals_for == null ? '—' : ({ V: 'Victoire', N: 'Nul', D: 'Défaite' } as any)[matchResult(m.goals_for, m.goals_against) ?? ''], m.goals_for == null ? '—' : matchPoints(m.goals_for, m.goals_against)]));
      }
      pdf.note('Barème officiel appliqué : victoire 3 points, nul 1 point, défaite 0 point.');
    },
  },
  {
    key: 'joueurs', group: 'Sport', label: 'Statistiques des joueurs', perms: ['sport.read'],
    description: 'Par joueur sur la période : matchs, titularisations, minutes, buts et cartons (feuilles de match validées et saisies).',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.from, p.to]; const tf = teamFilter('c.team_id', p, prm);
      const rows = await q<any>(`WITH mm AS (SELECT m.id FROM matches m JOIN competitions c ON c.id=m.competition_id WHERE c.club_id=$1 AND m.match_date BETWEEN $2 AND $3${tf})
        SELECT pl.full_name, t.name team_name, pl.position,
          COUNT(a.*)::int matchs, COUNT(a.*) FILTER (WHERE a.starter)::int titulaire, COALESCE(SUM(a.minutes),0)::int minutes,
          (SELECT COUNT(*)::int FROM match_events e WHERE e.player_id=pl.id AND e.ours AND e.type IN ('but','but_penalty') AND e.match_id IN (SELECT id FROM mm)) buts,
          (SELECT COUNT(*)::int FROM match_events e WHERE e.player_id=pl.id AND e.ours AND e.type='carton_jaune' AND e.match_id IN (SELECT id FROM mm)) jaunes,
          (SELECT COUNT(*)::int FROM match_events e WHERE e.player_id=pl.id AND e.ours AND e.type='carton_rouge' AND e.match_id IN (SELECT id FROM mm)) rouges
        FROM appearances a JOIN mm ON mm.id=a.match_id JOIN players pl ON pl.id=a.player_id LEFT JOIN teams t ON t.id=pl.team_id
        GROUP BY pl.id, t.name ORDER BY minutes DESC, pl.full_name`, prm);
      pdf.title('Statistiques des joueurs', `Du ${dfr(p.from)} au ${dfr(p.to)}`);
      pdf.table([{ h: 'Joueur', w: 2 }, { h: 'Équipe', w: 1.2 }, { h: 'Poste', w: 0.9 }, { h: 'Matchs', w: 0.6, align: 'right' }, { h: 'Titul.', w: 0.6, align: 'right' }, { h: 'Minutes', w: 0.7, align: 'right' }, { h: 'Buts', w: 0.5, align: 'right' }, { h: 'CJ', w: 0.4, align: 'right' }, { h: 'CR', w: 0.4, align: 'right' }],
        rows.map((r) => [r.full_name, r.team_name, r.position, r.matchs, r.titulaire, r.minutes, r.buts, r.jaunes, r.rouges]),
        { empty: 'Aucune participation enregistrée sur la période (feuilles de match non saisies).', total: ['Total', `${rows.length} joueur(s)`, '', '', '', sum(rows, (r) => r.minutes), sum(rows, (r) => r.buts), sum(rows, (r) => r.jaunes), sum(rows, (r) => r.rouges)] });
    },
  },
  // ------------------------------------------------------------ Formation
  {
    key: 'presences', group: 'Formation', label: 'Présences aux entraînements', perms: ['youth.read'],
    description: 'Séances et taux de présence par catégorie de jeunes, puis par joueur.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.from, p.to]; const cf = catFilter('y.id', p, prm);
      const cats = await q<any>(`SELECT y.name, COUNT(DISTINCT s.id)::int seances, COUNT(a.*)::int pointages, COUNT(a.*) FILTER (WHERE a.present)::int presents
        FROM youth_categories y LEFT JOIN training_sessions s ON s.youth_category_id=y.id AND s.session_date BETWEEN $2 AND $3 LEFT JOIN attendances a ON a.session_id=s.id
        WHERE y.club_id=$1${cf} GROUP BY y.id ORDER BY y.name`, prm);
      const prm2: any[] = [p.clubId, p.from, p.to]; const cf2 = catFilter('y.id', p, prm2);
      const kids = await q<any>(`SELECT pl.full_name, y.name cat, COUNT(a.*)::int pointages, COUNT(a.*) FILTER (WHERE a.present)::int presents
        FROM attendances a JOIN training_sessions s ON s.id=a.session_id AND s.session_date BETWEEN $2 AND $3 JOIN youth_categories y ON y.id=s.youth_category_id JOIN players pl ON pl.id=a.player_id
        WHERE y.club_id=$1${cf2} GROUP BY pl.id, y.name ORDER BY y.name, pl.full_name`, prm2);
      const rate = (a: number, b: number) => (b ? num(Math.round((a / b) * 1000) / 10, '%') : 'Données manquantes');
      pdf.title('Présences aux entraînements', `Du ${dfr(p.from)} au ${dfr(p.to)}`);
      pdf.table([{ h: 'Catégorie', w: 2.4 }, { h: 'Séances', w: 0.8, align: 'right' }, { h: 'Pointages', w: 0.8, align: 'right' }, { h: 'Présents', w: 0.8, align: 'right' }, { h: 'Taux de présence', w: 1.1, align: 'right' }],
        cats.map((c) => [c.name, c.seances, c.pointages, c.presents, rate(c.presents, c.pointages)]),
        { total: ['Total', sum(cats, (c) => c.seances), sum(cats, (c) => c.pointages), sum(cats, (c) => c.presents), rate(sum(cats, (c) => c.presents), sum(cats, (c) => c.pointages))] });
      pdf.section('Par joueur');
      pdf.table([{ h: 'Joueur', w: 2.4 }, { h: 'Catégorie', w: 2 }, { h: 'Séances pointées', w: 1, align: 'right' }, { h: 'Présences', w: 0.9, align: 'right' }, { h: 'Taux', w: 0.8, align: 'right' }],
        kids.map((k) => [k.full_name, k.cat, k.pointages, k.presents, rate(k.presents, k.pointages)]), { empty: 'Aucune présence saisie sur la période.' });
    },
  },
  // ------------------------------------------------------------ École de loisirs
  {
    key: 'ecole_synthese', group: 'École de loisirs', label: 'Synthèse de l’école', perms: ['school.finance.read'], school: true,
    description: 'Inscrits, dossiers, présence, recettes prévues / facturées / encaissées, impayés, dépenses, résultat.',
    async render(pdf, p) {
      const d = await schoolDashboard(p.clubId, true, { from: p.from, to: p.to, season_id: p.season.id, category_id: p.youthCategoryId ?? undefined });
      pdf.title('École de loisirs : synthèse', `Du ${dfr(p.from)} au ${dfr(p.to)} · saison ${p.season.label}`);
      const M = 'Données manquantes';
      pdf.cards([['Enfants inscrits', String(d.counts.inscrits)], ['Actifs', String(d.counts.actifs)], ['Dossiers incomplets', String(d.counts.dossiers_incomplets)], ['Présence', d.presence ? num(Number(d.presence.taux), '%') : M]]);
      const f = d.finance;
      pdf.section('Recettes');
      pdf.cards([['Prévues', f.prevu_cents == null ? M : mad(f.prevu_cents)], ['Facturées', f.facture_cents == null ? M : mad(f.facture_cents)], ['Encaissées', mad(f.encaisse_cents)], ['Impayés', mad(f.impayes_cents)],
        ['Taux de recouvrement', f.taux_recouvrement == null ? M : num(f.taux_recouvrement, '%')], ['Remises accordées', mad(f.remises_cents)]]);
      pdf.table([{ h: 'Frais', w: 2.4 }, { h: 'Facturé', w: 1.2, align: 'right' }, { h: 'Encaissé', w: 1.2, align: 'right' }], f.par_frais.map((x: any) => [x.label, mad(x.facture), mad(x.encaisse)]));
      pdf.section('Dépenses et résultat');
      pdf.cards([['Dépenses', f.depenses_cents == null ? M : mad(f.depenses_cents)], ['Coût moyen par enfant', f.cout_moyen_enfant_cents == null ? M : mad(f.cout_moyen_enfant_cents)], ['Résultat', f.resultat_cents == null ? M : mad(f.resultat_cents)], ['Valeur du stock', mad(f.stock_value_cents)]]);
      pdf.table([{ h: 'Nature de dépense', w: 3 }, { h: 'Montant', w: 1.2, align: 'right' }], f.depenses_par_nature.map((x: any) => [x.nature, mad(x.montant_cents)]), { empty: 'Données manquantes : aucune dépense de l’école sur la période.' });
      pdf.section('Budget approuvé');
      if (f.budget) pdf.table([{ h: '', w: 2 }, { h: 'Budget', w: 1.2, align: 'right' }, { h: 'Réalisé', w: 1.2, align: 'right' }], [['Recettes', mad(f.budget.recettes_cents), f.facture_cents == null ? M : mad(f.facture_cents)], ['Dépenses', mad(f.budget.depenses_cents), f.depenses_cents == null ? M : mad(f.depenses_cents)]]);
      else pdf.missing('Données manquantes : aucun budget approuvé pour le département École de loisirs sur la période.');
      pdf.note(f.methode);
    },
  },
  {
    key: 'ecole_inscrits', group: 'École de loisirs', label: 'Liste des enfants inscrits', perms: ['school.families'], school: true,
    description: 'Enfants inscrits pour la saison, par catégorie : statut, dossier, assurance et licence.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.season.id]; let w = '';
      if (p.youthCategoryId) { prm.push(p.youthCategoryId); w = ` AND e.youth_category_id=$${prm.length}`; }
      const rows = await q<any>(`SELECT k.code, k.last_name, k.first_name, k.birth_date, f.name family_name, y.name cat, e.status, e.insurance_status, e.license_status, e.license_number,
          (SELECT COUNT(*)::int FROM school_documents d WHERE d.enrollment_id=e.id AND d.status='recu' AND (d.expires_on IS NULL OR d.expires_on >= CURRENT_DATE)) docs
        FROM school_enrollments e JOIN school_children k ON k.id=e.child_id JOIN school_families f ON f.id=k.family_id LEFT JOIN youth_categories y ON y.id=e.youth_category_id
        WHERE e.club_id=$1 AND e.season_id=$2${w} ORDER BY y.name NULLS LAST, k.last_name, k.first_name`, prm);
      pdf.title('École de loisirs : enfants inscrits', `Saison ${p.season.label}`);
      const L: any = { a_souscrire: 'À souscrire', en_cours: 'En cours', valide: 'Valide', expiree: 'Expirée', a_demander: 'À demander', demandee: 'Demandée' };
      for (const cat of Array.from(new Set(rows.map((r) => r.cat ?? 'Sans catégorie')))) {
        const part = rows.filter((r) => (r.cat ?? 'Sans catégorie') === cat);
        pdf.section(`${cat} (${part.length})`);
        pdf.table([{ h: 'N°', w: 1 }, { h: 'Nom et prénom', w: 2 }, { h: 'Né(e) le', w: 0.8 }, { h: 'Famille', w: 1.4 }, { h: 'Statut', w: 1 }, { h: 'Dossier', w: 0.6, align: 'center' }, { h: 'Assurance', w: 0.8 }, { h: 'Licence', w: 0.8 }],
          part.map((r) => [r.code, `${r.last_name} ${r.first_name}`, dfr(r.birth_date), r.family_name, st(r.status), `${r.docs}/${DOC_TYPES.length}`, L[r.insurance_status] ?? r.insurance_status, (L[r.license_status] ?? r.license_status) + (r.license_number ? ` (${r.license_number})` : '')]));
      }
      if (!rows.length) pdf.missing('Aucun enfant inscrit pour cette saison.');
      pdf.note('Document contenant des données personnelles de mineurs (loi 09-08) : diffusion limitée aux personnes habilitées.');
    },
  },
  {
    key: 'ecole_impayes', group: 'École de loisirs', label: 'Impayés des familles', perms: ['school.finance.read'], school: true,
    description: 'Échéances facturées non soldées à la date de fin, par famille, avec ancienneté.',
    async render(pdf, p) {
      const rows = await q<any>(`SELECT f.name family_name, f.guardian1_name, k.first_name, k.last_name, ch.label, ch.due_date,
          ch.amount_cents - ch.discount_cents - ${chargeBalanceSql}::bigint rest
        FROM school_charges ch JOIN school_enrollments e ON e.id=ch.enrollment_id JOIN school_children k ON k.id=e.child_id JOIN school_families f ON f.id=k.family_id
        WHERE ch.club_id=$1 AND ch.status='facturee' AND ch.due_date <= $2 AND ch.amount_cents - ch.discount_cents - ${chargeBalanceSql} > 0 ORDER BY f.name, ch.due_date`, [p.clubId, p.to]);
      pdf.title('École de loisirs : impayés', `Situation au ${dfr(p.to)}`);
      const fams = Array.from(new Set(rows.map((r) => r.family_name)));
      pdf.cards([['Total impayé', mad(sum(rows, (r) => r.rest))], ['Familles concernées', String(fams.length)], ['Échéances', String(rows.length)]]);
      pdf.table([{ h: 'Famille', w: 1.4 }, { h: 'Enfant', w: 1.3 }, { h: 'Échéance', w: 2.4 }, { h: 'Date', w: 0.8 }, { h: 'Retard', w: 0.8 }, { h: 'Reste dû', w: 1, align: 'right' }],
        rows.map((r) => [r.family_name, `${r.first_name} ${r.last_name}`, r.label, dfr(r.due_date), ageBucket(r.due_date, p.to), mad(r.rest)]),
        { total: ['Total', '', '', '', '', mad(sum(rows, (r) => r.rest))], empty: 'Aucun impayé à cette date.' });
    },
  },
  {
    key: 'ecole_paiements', group: 'École de loisirs', label: 'Journal des reçus de l’école', perms: ['school.finance.read'], school: true,
    description: 'Reçus émis sur la période (numéro, famille, mode, montant), annulations comprises.',
    async render(pdf, p) {
      const rows = await q<any>(`SELECT p.receipt_no, p.paid_on, p.method, p.amount_cents, p.cancelled_at, p.cancel_reason, f.name family_name, a.name account_name
        FROM school_payments p JOIN school_families f ON f.id=p.family_id LEFT JOIN bank_accounts a ON a.id=p.account_id WHERE p.club_id=$1 AND p.paid_on BETWEEN $2 AND $3 ORDER BY p.receipt_no`, [p.clubId, p.from, p.to]);
      const live = rows.filter((r) => !r.cancelled_at);
      pdf.title('École de loisirs : journal des reçus', `Du ${dfr(p.from)} au ${dfr(p.to)}`);
      const methods = Array.from(new Set(live.map((r) => r.method)));
      pdf.cards([['Encaissé', mad(sum(live, (r) => r.amount_cents))], ['Reçus valides', String(live.length)], ['Reçus annulés', String(rows.length - live.length)], ...methods.slice(0, 1).map((m) => [m, mad(sum(live.filter((r) => r.method === m), (r) => r.amount_cents))] as [string, string])]);
      pdf.table([{ h: 'Reçu', w: 1.3 }, { h: 'Date', w: 0.8 }, { h: 'Famille', w: 1.6 }, { h: 'Mode', w: 0.8 }, { h: 'Compte', w: 1.2 }, { h: 'Montant', w: 1, align: 'right' }, { h: 'État', w: 1.2 }],
        rows.map((r) => [r.receipt_no, dfr(r.paid_on), r.family_name, r.method, r.account_name, mad(r.amount_cents), r.cancelled_at ? `Annulé : ${r.cancel_reason ?? ''}` : 'Valide']),
        { total: ['Total valide', '', '', '', '', mad(sum(live, (r) => r.amount_cents)), ''], empty: 'Aucun reçu émis sur la période.' });
    },
  },
  {
    key: 'ecole_stock', group: 'École de loisirs', label: 'Stock d’équipements', perms: ['school.stock', 'school.finance.read'], school: true,
    description: 'Stock par article à la date de fin, valeur, ruptures, et mouvements de la période.',
    async render(pdf, p) {
      const items = await q<any>(`SELECT i.*, school_item_stock(i.id, $2::date) stock FROM school_items i WHERE i.club_id=$1 ORDER BY i.designation, i.size`, [p.clubId, p.to]);
      const moves = await q<any>(`SELECT m.move_date, m.type, m.quantity, i.designation, i.size, k.last_name, k.first_name FROM school_stock_moves m JOIN school_items i ON i.id=m.item_id
        LEFT JOIN school_enrollments e ON e.id=m.enrollment_id LEFT JOIN school_children k ON k.id=e.child_id WHERE m.club_id=$1 AND m.move_date BETWEEN $2 AND $3
        UNION ALL SELECT r.move_date, CASE WHEN r.type IN ('reception','achat') THEN 'achat' ELSE 'ajustement' END, r.qty, i.designation, i.size, NULL, NULL FROM store_moves r JOIN school_items i ON i.variant_id=r.variant_id WHERE r.club_id=$1 AND r.move_date BETWEEN $2 AND $3 AND r.type NOT IN ('dotation','retour_dotation') AND NOT EXISTS (SELECT 1 FROM school_stock_moves y WHERE y.move_id=r.id) ORDER BY 1`, [p.clubId, p.from, p.to]);
      pdf.title('École de loisirs : stock d’équipements', `Stock au ${dfr(p.to)} · mouvements du ${dfr(p.from)} au ${dfr(p.to)}`);
      pdf.table([{ h: 'Réf.', w: 0.8 }, { h: 'Article', w: 2 }, { h: 'Taille', w: 0.7 }, { h: 'Stock', w: 0.6, align: 'right' }, { h: 'Seuil', w: 0.5, align: 'right' }, { h: 'Coût unit.', w: 0.9, align: 'right' }, { h: 'Valeur', w: 1, align: 'right' }, { h: 'Fournisseur', w: 1.2 }],
        items.map((i) => [i.reference, i.designation, i.size, i.stock <= 0 ? `${i.stock} (rupture)` : i.stock <= i.min_quantity ? `${i.stock} (seuil)` : i.stock, i.min_quantity, mad(i.unit_cost_cents), mad(Math.max(0, i.stock) * Number(i.unit_cost_cents ?? 0)), i.supplier]),
        { total: ['Total', '', '', sum(items, (i) => i.stock), '', '', mad(sum(items, (i) => Math.max(0, i.stock) * Number(i.unit_cost_cents ?? 0))), ''], empty: 'Aucun article.' });
      pdf.section('Mouvements de la période');
      const T: any = { achat: 'Achat', remise: 'Remise', retour: 'Retour', ajustement: 'Ajustement' };
      pdf.table([{ h: 'Date', w: 0.8 }, { h: 'Type', w: 0.8 }, { h: 'Article', w: 2.2 }, { h: 'Quantité', w: 0.7, align: 'right' }, { h: 'Enfant', w: 1.8 }],
        moves.map((m) => [dfr(m.move_date), T[m.type] ?? m.type, `${m.designation}${m.size ? ` (${m.size})` : ''}`, m.quantity, m.last_name ? `${m.last_name} ${m.first_name}` : '—']), { empty: 'Aucun mouvement sur la période.' });
    },
  },
  // ------------------------------------------------------------ Store officiel : les rapports du module, à la période choisie
  ...STORE_REPORTS.map((r): Etat => ({
    key: `store_${r.key}`, group: 'Store officiel', label: r.label, description: r.description, perms: r.perms, store: true,
    async render(pdf, p) {
      const st = (await one<any>('SELECT near_min_pct, valuation FROM store_settings WHERE club_id=$1', [p.clubId]))!; const today = todayCasablanca();
      const rep = await buildReport(r.key, { clubId: p.clubId, from: p.from, to: p.to, filter: { clubId: p.clubId, from: p.from, to: p.to, ...(r.filters?.includes('product') && p.products?.length ? { productIds: p.products.map((x) => x.id) } : {}), ...(r.key.startsWith('achats') && p.supplier ? { supplierId: p.supplier.id } : {}) }, filterLabel: [r.filters?.includes('product') && p.products?.length ? productsText(p.products) : '', r.key.startsWith('achats') && p.supplier ? `fournisseur ${p.supplier.name}` : ''].filter(Boolean).join(' · '), near: st.near_min_pct, valuation: st.valuation, money: userCan(p.req, 'store.finance.read') || userCan(p.req, 'store.purchase'), asOf: r.key === 'stock' && p.to < today ? p.to : null });
      pdf.title(`Store : ${r.label.toLowerCase()}`, rep.subtitle); renderSections(pdf, rep);
    },
  })),
  // ------------------------------------------------------------ Management des risques
  {
    key: 'risques_rapport', group: 'Management des risques', label: 'Rapport de management des risques', perms: ['risk.read'],
    description: 'Rapport de la période choisie (mois, trimestre ou année) : niveaux, matrice, risques prioritaires, évaluations, actions, incidents, KRI, alertes.',
    async render(pdf, p) {
      const st = await riskSettings(p.clubId);
      const rs = (await riskRowsFor(p)).filter((r) => r.status !== 'cloture');
      pdf.title('Rapport de management des risques', period(p));
      if (!rs.length) { pdf.missing('Aucun risque enregistré dans le registre.'); }
      pdf.cards([['Risques suivis', String(rs.length)], ['Élevés', String(rs.filter((r) => r.current_level === 'eleve').length)], ['Modérés', String(rs.filter((r) => r.current_level === 'modere').length)], ['Faibles', String(rs.filter((r) => r.current_level === 'faible').length)],
        ['Non évalués', String(rs.filter((r) => r.current_level == null).length)], ['En traitement', String(rs.filter((r) => r.status === 'en_traitement').length)], ['Maîtrisés', String(rs.filter((r) => r.status === 'maitrise').length)], ['Actions en retard', String(rs.reduce((a, r) => a + r.actions_late, 0))]]);
      pdf.section('Matrice de criticité (risque actuel : résiduel si évalué, sinon inhérent)');
      drawMatrix(pdf, rs.map((r) => [r.residual_probability ?? r.inherent_probability, r.residual_impact ?? r.inherent_impact]), st);
      pdf.section('Cinq risques prioritaires');
      const top = rs.filter((r) => r.current_score != null && !r.closed).sort((a, b) => b.current_score - a.current_score).slice(0, 5);
      pdf.table([{ h: 'Risque', w: 0.9 }, { h: 'Intitulé', w: 2.6 }, { h: 'Criticité', w: 0.7, align: 'center' }, { h: 'Niveau', w: 0.7 }, { h: 'Responsable', w: 1.2 }, { h: 'Statut', w: 1.1 }],
        top.map((r) => [r.code, r.title, `${r.current_score}/25`, LEVELS[r.current_level], r.owner, RSTATUS[r.status]]), { empty: 'Aucun risque évalué.' });
      const ids = rs.map((r) => r.id);
      const newR = rs.filter((r) => String(r.identified_on).slice(0, 10) >= p.from && String(r.identified_on).slice(0, 10) <= p.to);
      pdf.section(`Risques identifiés sur la période (${newR.length})`);
      pdf.table([{ h: 'Risque', w: 0.9 }, { h: 'Intitulé', w: 3 }, { h: 'Identifié le', w: 0.9 }, { h: 'Origine du signalement', w: 1.2 }],
        newR.map((r) => [r.code, r.title, dfr(r.identified_on), r.source === 'alerte' ? 'Alerte automatique validée' : r.source === 'incident' ? 'Incident' : 'Saisie']), { empty: 'Aucun nouveau risque sur la période.' });
      const ev = ids.length ? await q<any>(`SELECT a.*, r.code FROM risk_assessments a JOIN risks r ON r.id=a.risk_id WHERE a.risk_id = ANY($1::int[]) AND a.assessed_on BETWEEN $2 AND $3 ORDER BY a.assessed_on`, [ids, p.from, p.to]) : [];
      pdf.section(`Évaluations réalisées (${ev.length})`);
      pdf.table([{ h: 'Date', w: 0.8 }, { h: 'Risque', w: 0.9 }, { h: 'Inhérent', w: 0.8, align: 'center' }, { h: 'Résiduel', w: 0.8, align: 'center' }, { h: 'Commentaire', w: 3 }],
        ev.map((a) => [dfr(a.assessed_on), a.code, score(a.inherent_probability, a.inherent_impact) ?? '—', score(a.residual_probability, a.residual_impact) ?? '—', a.comment]), { empty: 'Aucune évaluation sur la période.' });
      const acts = ids.length ? await q<any>(`SELECT a.*, r.code FROM actions a JOIN risks r ON r.id=a.risk_id WHERE a.risk_id = ANY($1::int[]) AND (a.status IN ('planifiee','en_cours') OR a.completed_at BETWEEN $2 AND $3) ORDER BY a.due_date`, [ids, p.from, p.to]) : [];
      const today = todayCasablanca();
      pdf.section('Plans de traitement : actions ouvertes et actions réalisées sur la période');
      pdf.table([{ h: 'Risque', w: 0.8 }, { h: 'Action', w: 2.6 }, { h: 'Stratégie', w: 0.8 }, { h: 'Responsable', w: 1.1 }, { h: 'Échéance', w: 0.8 }, { h: 'Statut', w: 0.9 }],
        acts.map((a) => [a.code, a.title, STRATEGIES[a.treatment_strategy] ?? '—', a.responsible, dfr(a.due_date), a.status === 'realisee' ? `Réalisée le ${dfr(a.completed_at)}` : String(a.due_date).slice(0, 10) < today ? 'En retard' : a.status === 'en_cours' ? 'En cours' : 'Planifiée']), { empty: 'Aucune action.' });
      const prm: any[] = [p.clubId, p.from, p.to];
      const inc = await q<any>(`SELECT i.code, i.occurred_on, i.title, i.severity, i.resolution_status, i.is_crisis FROM risk_incidents i WHERE i.club_id=$1 AND i.occurred_on BETWEEN $2 AND $3${p.scope ? ` AND i.department_id = ANY($4::int[])` : ''} ORDER BY i.occurred_on`, p.scope ? [...prm, p.scope.deps] : prm);
      pdf.section(`Incidents de la période (${inc.length})`);
      const ST: any = { ouvert: 'Ouvert', en_cours: 'En cours', resolu: 'Résolu', clos: 'Clos' };
      pdf.table([{ h: 'Incident', w: 0.9 }, { h: 'Date', w: 0.8 }, { h: 'Intitulé', w: 2.8 }, { h: 'Gravité', w: 0.8 }, { h: 'État', w: 0.8 }],
        inc.map((i) => [i.code + (i.is_crisis ? ' (crise)' : ''), dfr(i.occurred_on), i.title, SEVERITIES[i.severity], ST[i.resolution_status]]), { empty: 'Aucun incident sur la période.' });
      if (!p.scope) {
        const kris = await kriBoard(p.clubId, p.to);
        const watched = kris.filter((k) => k.active);
        pdf.section('Indicateurs clés de risque (mois de fin de période)');
        pdf.table([{ h: 'KRI', w: 0.7 }, { h: 'Indicateur', w: 2.8 }, { h: 'Valeur', w: 1.1, align: 'right' }, { h: 'Seuils (alerte / critique)', w: 1.3, align: 'right' }, { h: 'Statut', w: 1 }],
          watched.map((k) => [k.code, k.name, k.value == null ? 'Données manquantes' : kriVal(k, k.value), k.threshold_alert == null && k.threshold_critical == null ? 'À définir' : `${k.threshold_alert == null ? '—' : kriVal(k, Number(k.threshold_alert))} / ${k.threshold_critical == null ? '—' : kriVal(k, Number(k.threshold_critical))}`, KRI_STATUS[k.status]]));
        const dec = await q<any>(`SELECT a.reason, a.origin, a.risk_decision, a.risk_decision_reason, a.risk_decided_at, r.code FROM alerts a LEFT JOIN risks r ON r.id=a.risk_id WHERE a.club_id=$1 AND a.risk_decided_at::date BETWEEN $2 AND $3 ORDER BY a.risk_decided_at`, [p.clubId, p.from, p.to]);
        pdf.section(`Alertes examinées sur la période (${dec.length})`);
        const D: any = { converti: 'Transformée en risque', rattache: 'Rattachée à un risque', rejete: 'Rejetée' };
        pdf.table([{ h: 'Date', w: 0.8 }, { h: 'Origine', w: 0.8 }, { h: 'Alerte', w: 3 }, { h: 'Décision', w: 1.4 }],
          dec.map((a) => [dfr(a.risk_decided_at), a.origin === 'kri' ? 'KRI' : 'Règle', a.reason, `${D[a.risk_decision]}${a.code ? ` (${a.code})` : ''}${a.risk_decision_reason ? ` : ${a.risk_decision_reason}` : ''}`]), { empty: 'Aucune décision sur la période.' });
      }
      pdf.note(`Criticité = probabilité × impact (échelles de 1 à 5). Faible : 1 à ${st.low_max} ; modéré : ${st.low_max + 1} à ${st.moderate_max} ; élevé : ${st.moderate_max + 1} à 25. Démarche inspirée de l’ISO 31000:2018 et du COSO ERM 2017.`);
    },
  },
  {
    key: 'risques_cartographie', group: 'Management des risques', label: 'Cartographie des risques', perms: ['risk.read'],
    description: 'Matrices 5 × 5 du risque inhérent et du risque résiduel, puis répartition des risques par catégorie.',
    async render(pdf, p) {
      const st = await riskSettings(p.clubId);
      const rs = (await riskRowsFor(p)).filter((r) => r.status !== 'cloture');
      pdf.title('Cartographie des risques', `Situation au ${dfr(todayCasablanca())}${p.departmentName ? ` · ${p.departmentName}` : ''}`);
      pdf.section('Risque inhérent (avant mesures de maîtrise)');
      drawMatrix(pdf, rs.map((r) => [r.inherent_probability, r.inherent_impact]), st);
      pdf.section('Risque résiduel (après traitement)');
      drawMatrix(pdf, rs.map((r) => [r.residual_probability, r.residual_impact]), st);
      const cats = await q<any>('SELECT id, name FROM risk_categories WHERE club_id=$1 ORDER BY sort', [p.clubId]);
      for (const c of cats) {
        const part = rs.filter((r) => r.categories.some((x: any) => x.id === c.id)); if (!part.length) continue;
        pdf.section(`${c.name} (${part.length})`);
        pdf.table([{ h: 'Risque', w: 0.9 }, { h: 'Intitulé', w: 2.8 }, { h: 'Inhérent', w: 0.8, align: 'center' }, { h: 'Résiduel', w: 0.8, align: 'center' }, { h: 'Niveau actuel', w: 0.9 }, { h: 'Statut', w: 1.1 }],
          part.sort((a, b) => (b.current_score ?? 0) - (a.current_score ?? 0)).map((r) => [r.code, r.title, r.inherent_score ?? '—', r.residual_score ?? '—', LEVELS[r.current_level] ?? 'Non évalué', RSTATUS[r.status]]));
      }
      if (!rs.length) pdf.missing('Aucun risque enregistré dans le registre.');
    },
  },
  {
    key: 'risques_registre', group: 'Management des risques', label: 'Registre détaillé des risques', perms: ['risk.read'],
    description: 'Fiche complète de chaque risque : causes, conséquences, évaluations inhérente et résiduelle, mesures, responsable, statut.',
    async render(pdf, p) {
      const rs = await riskRowsFor(p);
      pdf.title('Registre détaillé des risques', `${rs.length} risque(s) au ${dfr(todayCasablanca())}`);
      if (!rs.length) { pdf.missing('Aucun risque enregistré dans le registre.'); return; }
      for (const r of rs) riskFiche(pdf, r);
    },
  },
  {
    key: 'risques_actions', group: 'Management des risques', label: 'Rapport des actions correctives', perms: ['risk.read'],
    description: 'Actions de traitement des risques : stratégie, responsable, budget, échéance, statut, retards, résultats.',
    async render(pdf, p) {
      const rs = await riskRowsFor(p); const ids = rs.map((r) => r.id); const today = todayCasablanca();
      const acts = ids.length ? await q<any>(`SELECT a.*, r.code FROM actions a JOIN risks r ON r.id=a.risk_id WHERE a.risk_id = ANY($1::int[]) AND (a.status IN ('planifiee','en_cours') OR a.due_date BETWEEN $2 AND $3 OR a.completed_at BETWEEN $2 AND $3) ORDER BY a.due_date`, [ids, p.from, p.to]) : [];
      const late = acts.filter((a) => ['planifiee', 'en_cours'].includes(a.status) && String(a.due_date).slice(0, 10) < today);
      pdf.title('Rapport des actions correctives', period(p));
      pdf.cards([['Actions', String(acts.length)], ['En retard', String(late.length)], ['Réalisées', String(acts.filter((a) => a.status === 'realisee').length)], ['Budget prévu', mad(acts.reduce((s, a) => s + Number(a.budget_cents ?? 0), 0))]]);
      pdf.table([{ h: 'Risque', w: 0.8 }, { h: 'Action et objectif', w: 2.6 }, { h: 'Stratégie', w: 0.8 }, { h: 'Responsable', w: 1 }, { h: 'Priorité', w: 0.6 }, { h: 'Échéance', w: 0.8 }, { h: 'Statut', w: 0.9 }, { h: 'Résultat obtenu', w: 1.5 }],
        acts.map((a) => [a.code, a.title + (a.objective ? `\nObjectif : ${a.objective}` : ''), STRATEGIES[a.treatment_strategy] ?? '—', a.responsible, a.priority ?? '—', dfr(a.due_date),
          a.status === 'realisee' ? 'Réalisée' : a.status === 'abandonnee' ? 'Abandonnée' : String(a.due_date).slice(0, 10) < today ? 'EN RETARD' : a.status === 'en_cours' ? 'En cours' : 'Planifiée', a.actual_result ?? '—']), { empty: 'Aucune action de traitement.' });
    },
  },
  {
    key: 'risques_incidents', group: 'Management des risques', label: 'Rapport des incidents', perms: ['risk.read'],
    description: 'Incidents de la période : gravité, conséquences, mesures immédiates, résolution, retour d’expérience, crises.',
    async render(pdf, p) {
      const prm: any[] = [p.clubId, p.from, p.to];
      const rows = await q<any>(`SELECT i.*, c.name dom, r.code rcode, COALESCE(u.full_name, i.responsible_name) resp FROM risk_incidents i LEFT JOIN risk_categories c ON c.id=i.category_id LEFT JOIN risks r ON r.id=i.risk_id LEFT JOIN users u ON u.id=i.responsible_user_id
        WHERE i.club_id=$1 AND i.occurred_on BETWEEN $2 AND $3${p.scope ? ` AND i.department_id = ANY($4::int[])` : ''} ORDER BY i.occurred_on`, p.scope ? [...prm, p.scope.deps] : prm);
      pdf.title('Rapport des incidents', period(p));
      pdf.cards([['Incidents', String(rows.length)], ['Graves ou critiques', String(rows.filter((i) => ['grave', 'critique'].includes(i.severity)).length)], ['Crises', String(rows.filter((i) => i.is_crisis).length)], ['Non résolus', String(rows.filter((i) => ['ouvert', 'en_cours'].includes(i.resolution_status)).length)]]);
      const ST: any = { ouvert: 'Ouvert', en_cours: 'En cours', resolu: 'Résolu', clos: 'Clos' };
      for (const i of rows) {
        pdf.section(`${i.code} · ${dfr(i.occurred_on)} · ${i.title}`);
        pdf.table([{ h: 'Rubrique', w: 1.2 }, { h: 'Contenu', w: 4.5 }], [
          ['Domaine', i.dom ?? '—'], ['Gravité', SEVERITIES[i.severity]], ['Description', i.description], ['Personnes ou services', i.people_involved ?? '—'], ['Conséquences', i.consequences ?? '—'],
          ['Mesures immédiates', i.immediate_measures ?? '—'], ['Responsable', i.resp ?? '—'], ['État', `${ST[i.resolution_status]}${i.resolved_on ? ` le ${dfr(i.resolved_on)}` : ''}`], ['Retour d’expérience', i.lessons_learned ?? '—'],
          ['Risque relié', i.rcode ?? '—'], ['Crise', i.is_crisis ? (i.crisis_status === 'retour_normale' ? `Retour à la normale le ${dfr(i.crisis_closed_on)}` : 'Crise active') : 'Non']], { fs: 7.5 });
        if (i.is_crisis) {
          const log = await q<any>(`SELECT l.*, u.full_name FROM risk_crisis_log l LEFT JOIN users u ON u.id=l.user_id WHERE l.incident_id=$1 ORDER BY l.at`, [i.id]);
          const K: any = { decision: 'Décision', mesure: 'Mesure de réponse', communication: 'Communication', retour_normale: 'Retour à la normale', autre: 'Autre' };
          pdf.table([{ h: 'Date', w: 1 }, { h: 'Type', w: 1 }, { h: 'Journal de crise', w: 3.7 }], log.map((l) => [new Date(l.at).toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca', dateStyle: 'short', timeStyle: 'short' }), K[l.kind], `${l.text}${l.full_name ? ` (${l.full_name})` : ''}`]), { empty: 'Journal de crise vide.' });
        }
      }
      if (!rows.length) pdf.missing('Aucun incident enregistré sur la période.');
    },
  },
  {
    key: 'risques_financiers', group: 'Management des risques', label: 'Rapport des risques financiers', perms: ['risk.read'],
    description: 'Risques de la catégorie financière et indicateurs clés de risque financiers issus du contrôle de gestion.',
    async render(pdf, p) {
      const st = await riskSettings(p.clubId);
      const rs = (await riskRowsFor(p)).filter((r) => r.categories.some((c: any) => c.family === 'financier') && r.status !== 'cloture');
      pdf.title('Rapport des risques financiers', period(p));
      drawMatrix(pdf, rs.map((r) => [r.residual_probability ?? r.inherent_probability, r.residual_impact ?? r.inherent_impact]), st);
      pdf.table([{ h: 'Risque', w: 0.9 }, { h: 'Intitulé', w: 2.6 }, { h: 'Criticité', w: 0.7, align: 'center' }, { h: 'Niveau', w: 0.7 }, { h: 'Actions ouvertes / en retard', w: 1.1, align: 'center' }, { h: 'Statut', w: 1 }],
        rs.sort((a, b) => (b.current_score ?? 0) - (a.current_score ?? 0)).map((r) => [r.code, r.title, r.current_score ?? '—', LEVELS[r.current_level] ?? 'Non évalué', `${r.actions_open} / ${r.actions_late}`, RSTATUS[r.status]]), { empty: 'Aucun risque financier enregistré.' });
      if (!p.scope) {
        const kris = (await kriBoard(p.clubId, p.to)).filter((k) => k.family === 'financier' && k.active);
        pdf.section('Indicateurs clés de risque financiers');
        pdf.table([{ h: 'KRI', w: 0.7 }, { h: 'Indicateur', w: 2.4 }, { h: 'Formule', w: 2.4 }, { h: 'Valeur', w: 1, align: 'right' }, { h: 'Statut', w: 0.9 }],
          kris.map((k) => [k.code, k.name, k.formula, k.value == null ? 'Données manquantes' : kriVal(k, k.value), KRI_STATUS[k.status]]));
        for (const k of kris.filter((k) => k.value == null && k.reason)) pdf.note(`${k.code} : ${k.reason}`);
      }
    },
  },
  // ------------------------------------------------------------ Contrôle
  {
    key: 'audit', group: 'Contrôle', label: 'Journal d’audit', perms: ['audit.read'], clubWide: true,
    description: 'Opérations enregistrées sur la période : qui, quand, quoi, motif (2 000 lignes au plus).',
    async render(pdf, p) {
      const rows = await q<any>(`SELECT at, user_label, action, entity, entity_id, reason FROM audit_log WHERE club_id=$1 AND at::date BETWEEN $2 AND $3 ORDER BY at LIMIT 2001`, [p.clubId, p.from, p.to]);
      pdf.title('Journal d’audit', `Du ${dfr(p.from)} au ${dfr(p.to)}`);
      pdf.table([{ h: 'Date et heure', w: 1.1 }, { h: 'Utilisateur', w: 1.3 }, { h: 'Action', w: 0.8 }, { h: 'Élément', w: 1.4 }, { h: 'Motif', w: 2.4 }],
        rows.slice(0, 2000).map((r) => [new Date(r.at).toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca', dateStyle: 'short', timeStyle: 'short' }), r.user_label, r.action, `${r.entity}${r.entity_id ? ` n° ${r.entity_id}` : ''}`, r.reason]), { fs: 7 });
      if (rows.length > 2000) pdf.note('Plus de 2 000 opérations : réduisez la période pour obtenir le journal complet.');
    },
  },
];


// ------------------------------------------------------------ Aides du management des risques
async function riskRowsFor(p: EtatParams) {
  const prm: any[] = []; let w = ' AND r.archived_at IS NULL';
  if (p.departmentId) { prm.push(p.departmentId); w += ` AND r.department_id = $${prm.length + 1}`; }
  return loadRisks(p.clubId, p.scope, w, prm);
}
const kriVal = (k: any, v: number) => `${num(v)}${k.unit === '%' ? ' %' : k.unit === 'MAD' ? ' MAD' : k.unit === 'jours' ? ' j' : ''}`;
const LEVEL_COLORS: Record<string, string> = { faible: '#cfe8d6', modere: '#fbe3b0', eleve: '#f4b9ad' };
/** Matrice 5 × 5 : impact en abscisse, probabilité en ordonnée ; chaque case indique le nombre de risques. */
function drawMatrix(pdf: Pdf, points: [any, any][], st: any) {
  const { doc, X } = pdf; const cell = 34, labW = 70, top0 = 14;
  pdf.ensure(cell * 5 + 60);
  const y0 = doc.y + top0; const x0 = X + labW;
  const counts: Record<string, number> = {}; let n = 0;
  for (const [pr, im] of points) if (pr && im) { counts[`${pr}-${im}`] = (counts[`${pr}-${im}`] ?? 0) + 1; n++; }
  doc.font('B').fontSize(7).fillColor('#5b6660').text('Probabilité', X, y0 - 12, { width: labW });
  for (let pr = 5; pr >= 1; pr--) {
    const y = y0 + (5 - pr) * cell;
    doc.font('R').fontSize(6.5).fillColor('#333').text(`${pr} · ${PROBABILITY[pr]}`, X, y + cell / 2 - 4, { width: labW - 4, align: 'right' });
    for (let im = 1; im <= 5; im++) {
      const x = x0 + (im - 1) * cell; const sc = pr * im; const lvl = levelOf(sc, st)!;
      doc.rect(x, y, cell, cell).fillAndStroke(LEVEL_COLORS[lvl], '#ffffff');
      const c = counts[`${pr}-${im}`];
      doc.font('R').fontSize(5.5).fillColor('#6b6b6b').text(String(sc), x + 2, y + 2, { width: cell - 4, lineBreak: false });
      if (c) doc.font('B').fontSize(12).fillColor('#111').text(String(c), x, y + cell / 2 - 7, { width: cell, align: 'center', lineBreak: false });
    }
  }
  for (let im = 1; im <= 5; im++) doc.font('R').fontSize(6).fillColor('#333').text(`${im} · ${IMPACT[im]}`, x0 + (im - 1) * cell, y0 + 5 * cell + 3, { width: cell, align: 'center' });
  doc.font('B').fontSize(7).fillColor('#5b6660').text('Impact', x0, y0 + 5 * cell + 22, { width: cell * 5, align: 'center' });
  const lx = x0 + cell * 5 + 24; let ly = y0;
  for (const [k, lab] of [['eleve', `Élevé (${st.moderate_max + 1} à 25)`], ['modere', `Modéré (${st.low_max + 1} à ${st.moderate_max})`], ['faible', `Faible (1 à ${st.low_max})`]]) {
    doc.rect(lx, ly, 10, 10).fill(LEVEL_COLORS[k]); doc.font('R').fontSize(7.5).fillColor('#111').text(lab, lx + 14, ly + 1.5, { lineBreak: false }); ly += 16;
  }
  doc.font('R').fontSize(7.5).fillColor('#5b6660').text(`${n} risque(s) évalué(s) placé(s) ; ${points.length - n} non évalué(s).`, lx, ly + 6, { width: 170 });
  doc.fillColor('#111'); doc.x = X; doc.y = y0 + 5 * cell + 36;
}
function riskFiche(pdf: Pdf, r: any) {
  pdf.section(`${r.code} · ${r.title}`);
  const ev = (pr: any, im: any, sc: any, lv: any) => (pr ? `P ${pr} (${PROBABILITY[pr]}) × I ${im} (${IMPACT[im]}) = ${sc} · ${LEVELS[lv]}` : 'Non évalué');
  pdf.table([{ h: 'Rubrique', w: 1.3 }, { h: 'Contenu', w: 4.4 }], [
    ['Catégories', r.categories.map((c: any) => c.name + (c.primary ? ' (principale)' : '')).join(' ; ') + (r.subcategory ? ` · sous-catégorie : ${r.subcategory}` : '')],
    ['Origine', r.origin === 'externe' ? 'Externe' : 'Interne'], ['Description', r.description ?? '—'], ['Causes potentielles', r.causes ?? '—'], ['Conséquences possibles', r.consequences ?? '—'],
    ['Objectif stratégique concerné', (r.strategic_objective ?? '—') + (r.is_strategic ? ' · risque stratégique (comité directeur)' : '')],
    ['Identifié le', dfr(r.identified_on)], ['Responsable', `${r.owner ?? '—'}${r.department_name ? ` · ${r.department_name}` : ''}`],
    ['Risque inhérent', ev(r.inherent_probability, r.inherent_impact, r.inherent_score, r.inherent_level)], ['Mesures de prévention existantes', r.existing_controls ?? '—'],
    ['Mesures correctives proposées', r.proposed_measures ?? '—'], ['Stratégie de traitement', STRATEGIES[r.treatment_strategy] ?? '—'],
    ['Risque résiduel', ev(r.residual_probability, r.residual_impact, r.residual_score, r.residual_level)], ['Prochaine évaluation', dfr(r.next_review_on)],
    ['Statut', `${RSTATUS[r.status]}${r.archived_at ? ' (archivé)' : ''}`], ['Actions', `${r.actions_total} au total · ${r.actions_open} ouverte(s) · ${r.actions_late} en retard · ${r.actions_done} réalisée(s)`]], { fs: 7.5 });
}

const productsText = (l: { name: string }[]) => `${l.length > 1 ? `${l.length} produits : ` : 'produit : '}${l.slice(0, 6).map((x) => x.name).join(', ')}${l.length > 6 ? ` et ${l.length - 6} autre(s)` : ''}`;
/** États accessibles à l'utilisateur, selon ses droits, son périmètre et l'activation de l'école. */
export async function availableEtats(req: Request) {
  const scope = await scopeOf(req);
  const school = await one<any>('SELECT department_id FROM school_settings WHERE club_id=$1', [req.user!.club_id]);
  const shop = await one<any>('SELECT department_id FROM store_settings WHERE club_id=$1', [req.user!.club_id]);
  return ETATS.filter((e) => {
    if (!e.perms.some((p) => userCan(req, p as any))) return false;
    if (e.clubWide && scope) return false;
    if (e.store && (!shop || (scope && !scope.deps.includes(shop.department_id)))) return false;
    if (e.school && (!school || (scope && !scope.deps.includes(school.department_id)))) return false;
    return true;
  });
}

export function assertEtats(keys: string[], allowed: Etat[]) {
  const map = new Map(allowed.map((e) => [e.key, e]));
  const refused = keys.filter((k) => !map.has(k));
  if (refused.length) throw new HttpError(403, `État(s) non autorisé(s) avec vos droits : ${refused.map((k) => ETATS.find((e) => e.key === k)?.label ?? k).join(', ')}.`);
  return ETATS.filter((e) => keys.includes(e.key));   // ordre du catalogue
}
