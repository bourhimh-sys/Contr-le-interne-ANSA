// Moteur d'alertes paramétrable. Seuils définis par le club ; une valeur manquante ne déclenche jamais d'alerte.
import { refreshStoreAlerts } from './store-alerts.js';
import { q, one } from '../db/index.js';
import { kpiF1, kpiBoard, budgetVsActual } from './kpi.js';
import { addDays, monthStart, monthEnd } from './kpi-core.js';
import { refreshKris } from './risks.js';

const fmt = (c: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(c / 100).replace(/\u202f|\u00a0/g, ' ') + ' MAD';
const dfr = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
function cmp(v: number, c: string, t: number) { return c === '<' ? v < t : c === '<=' ? v <= t : c === '>' ? v > t : v >= t; }

interface Hit { key: string; reason: string; kpi_code?: string; due_date?: string | null }

export async function evaluateRule(rule: any, clubId: number, seasonId: number | null, today: string): Promise<Hit[]> {
  const hits: Hit[] = [];
  const m = monthStart(today);
  switch (rule.type) {
    case 'tresorerie_min': {
      if (rule.threshold == null) return [];
      const f1 = await kpiF1(clubId, today);
      if (f1.value == null) return [];   // donnée manquante : pas d'alerte
      const v = f1.value / 100;
      if (cmp(v, rule.comparator || '<', Number(rule.threshold)))
        hits.push({ key: `treso:${today}`, kpi_code: 'F1', reason: `Trésorerie disponible de ${fmt(f1.value)} au ${dfr(today)}, sous le seuil fixé (${fmt(Number(rule.threshold) * 100)}).` });
      break;
    }
    case 'depassement_budget': {
      if (!seasonId || rule.threshold == null) return [];
      const season = await one<any>('SELECT start_date FROM seasons WHERE id=$1', [seasonId]);
      const rows = await budgetVsActual({ clubId, seasonId }, { start: season.start_date, end: monthEnd(today) });
      for (const r of rows) {
        if (r.kind !== 'depense' || r.budget == null || r.budget === 0) continue;
        const limit = r.budget * (1 + Number(rule.threshold) / 100);
        if (r.comptabilise > limit)
          hits.push({ key: `budget:${r.id}:${m}`, kpi_code: 'F3', reason: `Dépassement budgétaire « ${r.name} » : ${fmt(r.comptabilise)} comptabilisés pour ${fmt(r.budget)} budgétés en cumul (${r.taux} %, tolérance ${rule.threshold} %).` });
      }
      break;
    }
    case 'creance_echue': {
      const lim = addDays(today, -(rule.days ?? 0));
      const rows = await q<any>(`SELECT r.id,r.reference,r.due_date,tp.name tiers, r.due_cents-COALESCE((SELECT SUM(amount_cents) FROM revenue_receipts x WHERE x.revenue_id=r.id),0) rest
        FROM revenues r LEFT JOIN third_parties tp ON tp.id=r.third_party_id WHERE r.club_id=$1 AND NOT r.cancelled AND r.due_cents IS NOT NULL AND r.due_date < $2`, [clubId, lim]);
      for (const r of rows) if (r.rest > 0 && (rule.threshold == null || r.rest / 100 >= Number(rule.threshold)))
        hits.push({ key: `creance:${r.id}`, kpi_code: 'F6', reason: `Créance ${r.reference} (${r.tiers ?? 'tiers non renseigné'}) échue le ${dfr(r.due_date)} : reste ${fmt(r.rest)} à encaisser.` });
      break;
    }
    case 'dette_echue': {
      const lim = addDays(today, -(rule.days ?? 0));
      const rows = await q<any>(`SELECT e.id,e.reference,e.due_date,tp.name tiers, e.invoiced_cents-COALESCE((SELECT SUM(amount_cents) FROM expense_payments x WHERE x.expense_id=e.id),0) rest
        FROM expenses e LEFT JOIN third_parties tp ON tp.id=e.third_party_id WHERE e.club_id=$1 AND NOT e.cancelled AND e.invoiced_cents IS NOT NULL AND e.due_date < $2`, [clubId, lim]);
      for (const r of rows) if (r.rest > 0 && (rule.threshold == null || r.rest / 100 >= Number(rule.threshold)))
        hits.push({ key: `dette:${r.id}`, kpi_code: 'F7', reason: `Dette ${r.reference} (${r.tiers ?? 'tiers non renseigné'}) échue le ${dfr(r.due_date)} : reste ${fmt(r.rest)} à payer.` });
      break;
    }
    case 'contrat_echeance': {
      const horizon = addDays(today, rule.days ?? 30);
      const rows = await q<any>(`SELECT id,title,end_date,renewal_date FROM contracts WHERE club_id=$1 AND status IN ('actif','en_negociation')
        AND ((end_date BETWEEN $2 AND $3) OR (renewal_date BETWEEN $2 AND $3))`, [clubId, today, horizon]);
      for (const r of rows) {
        const d = r.renewal_date && r.renewal_date >= today && r.renewal_date <= horizon ? r.renewal_date : r.end_date;
        hits.push({ key: `contrat:${r.id}:${d}`, due_date: d, reason: `Contrat « ${r.title} » : ${d === r.renewal_date ? 'date de renouvellement' : 'fin'} le ${dfr(d)}.` });
      }
      break;
    }
    case 'ecart_prevision':
    case 'kpi_seuil': {
      if (!seasonId || !rule.kpi_code || rule.threshold == null) return [];
      const board = await kpiBoard({ clubId, seasonId }, today);
      const it = board.items.find((i: any) => i.definition.code === rule.kpi_code);
      if (!it) return [];
      if (rule.type === 'kpi_seuil') {
        const v = it.cumul.display;
        if (v == null) return [];
        if (cmp(v, rule.comparator || '<', Number(rule.threshold)))
          hits.push({ key: `kpi:${rule.kpi_code}:${m}`, kpi_code: rule.kpi_code, reason: `${it.definition.name} = ${v} ${it.definition.unit} (cumul), seuil ${rule.comparator || '<'} ${rule.threshold}.` });
      } else {
        const va = it.variance;
        if (va.gap_value == null || va.assessment !== 'defavorable') return [];
        const rel = va.gap_relative ?? null;
        if (rel != null && Math.abs(rel) > Number(rule.threshold))
          hits.push({ key: `ecart:${rule.kpi_code}:${m}`, kpi_code: rule.kpi_code, reason: `Écart défavorable sur ${it.definition.name} : réel ${va.actual}, objectif ${va.target} (écart ${rel} ${va.gap_relative_unit}).` });
      }
      break;
    }
    case 'rapport_retard': {
      const rows = await q<any>(`SELECT id,title,due_date FROM report_obligations WHERE club_id=$1 AND submitted_on IS NULL AND due_date < $2`, [clubId, today]);
      for (const r of rows) hits.push({ key: `rapport:${r.id}`, reason: `Rapport « ${r.title} » attendu le ${dfr(r.due_date)} non transmis.` });
      if (rule.days != null) {
        const prev = monthStart(addDays(m, -1));
        const deadline = addDays(monthEnd(prev), rule.days);
        if (today > deadline) {
          const rep = await one<any>(`SELECT id FROM reports WHERE club_id=$1 AND month=$2 AND status='valide'`, [clubId, prev]);
          if (!rep) hits.push({ key: `rapport_mensuel:${prev}`, reason: `Rapport mensuel de ${prev.slice(5, 7)}/${prev.slice(0, 4)} non validé (échéance ${dfr(deadline)}).` });
        }
      }
      break;
    }
    case 'action_retard': {
      const lim = addDays(today, -(rule.days ?? 0));
      const rows = await q<any>(`SELECT id,title,due_date,responsible FROM actions WHERE club_id=$1 AND status IN ('planifiee','en_cours') AND due_date < $2 ${rule.kpi_code === 'corrective' ? 'AND is_corrective' : ''}`, [clubId, lim]);
      for (const r of rows) hits.push({ key: `action:${r.id}`, reason: `Action « ${r.title} » (${r.responsible}) en retard : échéance ${dfr(r.due_date)}.` });
      break;
    }
  }
  return hits;
}

export async function runAlerts(clubId: number, userId: number | null, today: string) {
  const season = await one<any>(`SELECT id FROM seasons WHERE club_id=$1 AND start_date<=$2 AND end_date>=$2 ORDER BY start_date DESC LIMIT 1`, [clubId, today]);
  const rules = await q<any>('SELECT * FROM alert_rules WHERE club_id=$1 AND active', [clubId]);
  let created = 0, resolved = 0;
  for (const rule of rules) {
    const hits = await evaluateRule(rule, clubId, season?.id ?? null, today);
    const keys = new Set(hits.map((h) => `${rule.id}|${h.key}`));
    for (const h of hits) {
      const dedup = `${rule.id}|${h.key}`;
      const due = h.due_date ?? addDays(today, rule.priority === 'haute' ? 7 : rule.priority === 'moyenne' ? 15 : 30);
      const ins = await one<any>(`INSERT INTO alerts(club_id,rule_id,dedup_key,kpi_code,priority,reason,responsible_user_id,due_date)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (club_id,dedup_key) DO NOTHING RETURNING id`,
        [clubId, rule.id, dedup, h.kpi_code ?? rule.kpi_code ?? null, rule.priority, h.reason, rule.responsible_user_id, due]);
      if (ins) { created++; await q('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [ins.id, userId, JSON.stringify({ evenement: 'detection', motif: h.reason })]); }
    }
    // Résolution automatique des alertes dont la condition a disparu (ex. créance encaissée)
    const open = await q<any>(`SELECT id,dedup_key FROM alerts WHERE club_id=$1 AND rule_id=$2 AND status IN ('ouverte','en_cours')`, [clubId, rule.id]);
    for (const a of open) {
      const entityKey = /^\d+\|(creance|dette|action|rapport|contrat):/.test(a.dedup_key) || /^\d+\|rapport_mensuel:/.test(a.dedup_key);
      if (entityKey && !keys.has(a.dedup_key)) {
        await q(`UPDATE alerts SET status='resolue', resolved_at=now() WHERE id=$1`, [a.id]);
        await q('INSERT INTO alert_history(alert_id,user_id,change) VALUES ($1,$2,$3)', [a.id, userId, JSON.stringify({ evenement: 'resolution_automatique', motif: 'La condition de déclenchement a disparu.' })]);
        resolved++;
      }
    }
  }
  // Indicateurs clés de risque : valeurs automatiques du mois et alertes de dépassement de seuil (identifiées « KRI »)
  const kri = await refreshKris(clubId, userId, today).catch(() => null);
  // Alertes du Store (seuils, ruptures, stock négatif, écarts d'inventaire, livraisons en retard), si le Store est initialisé
  const shop = await refreshStoreAlerts(clubId, userId, today).catch((e) => { console.error('Alertes du Store non actualisées :', e?.message ?? e); return null; });
  created += shop?.created ?? 0; resolved += shop?.resolved ?? 0;
  return { rules: rules.length, created, resolved, kri_alerts: kri?.alerts ?? 0 };
}
