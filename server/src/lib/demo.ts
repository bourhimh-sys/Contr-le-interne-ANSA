// =====================================================================
// Jeu de démonstration — DONNÉES ENTIÈREMENT FICTIVES
// Crée un club séparé, marqué is_demo = TRUE, affiché comme tel dans l'interface et les rapports.
// Utilisé par le script « npm run seed » et par la version HTML autonome.
// =====================================================================
import { pool } from '../db/index.js';
import { createClubWithAdmin } from './club.js';
import { hashPassword } from './http.js';
import { seedDemoStore } from './demo-store.js';

export const DEMO_NAME = 'FC Démonstration (données fictives)';

export async function seedDemo(DEMO_PASSWORD = 'Demo2026club', reset = false): Promise<{ created: boolean; clubId?: number }> {
  const NAME = DEMO_NAME;
  const existing = await pool.query('SELECT id FROM clubs WHERE is_demo AND name=$1', [NAME]);
  if (existing.rowCount) {
    if (!reset) return { created: false, clubId: existing.rows[0].id };
    const c = await pool.connect();
    try { await c.query('BEGIN'); await c.query('SET CONSTRAINTS ALL DEFERRED'); await c.query('DELETE FROM clubs WHERE id=$1', [existing.rows[0].id]); await c.query('COMMIT'); }
    catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  let seed = 42; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const Q = (s: string, p: any[] = []) => pool.query(s, p).then((r) => r.rows);
  const ONE = async (s: string, p: any[] = []) => (await Q(s, p))[0];
  const MAD = (x: number) => Math.round(x * 100);

  const { club, admin } = await createClubWithAdmin({ club_name: NAME, level: 'semi_professionnel', admin_email: 'admin@demo.club', admin_name: 'Admin Démo', admin_password: DEMO_PASSWORD, is_demo: true });
  const C = club.id;
  await Q(`UPDATE clubs SET short_name='FCD', primary_color='#0f5132', address='Adresse fictive, Agadir', email='contact@demo.club' WHERE id=$1`, [C]);
  const pw = await hashPassword(DEMO_PASSWORD);
  const users: Record<string, number> = { admin: admin.id };
  for (const [role, name] of [['president', 'Président Démo'], ['dg', 'Directeur Général Démo'], ['finance', 'Trésorier Démo'], ['sport', 'Responsable Sportif Démo'], ['formation', 'Responsable Formation Démo'], ['administratif', 'Secrétaire Général Démo'], ['auditeur', 'Auditeur Démo']])
    users[role] = (await ONE('INSERT INTO users(club_id,email,full_name,role,password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id', [C, `${role}@demo.club`, name, role, pw])).id;

  const season = await ONE(`INSERT INTO seasons(club_id,label,start_date,end_date) VALUES ($1,'2026-2027','2026-07-01','2027-06-30') RETURNING *`, [C]);
  const cats: Record<string, number> = Object.fromEntries((await Q('SELECT id,code,kind FROM categories WHERE club_id=$1', [C])).map((c) => [`${c.kind[0]}:${c.code}`, c.id]));
  const deps: Record<string, number> = Object.fromEntries((await Q('SELECT id,name FROM departments WHERE club_id=$1', [C])).map((d) => [d.name, d.id]));
  const D1 = deps['Équipe première'], DF = deps['Formation'], DA = deps['Administration'], DC = deps['Commercial et marketing'];
  const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(2026, 6 + i, 1)); return d.toISOString().slice(0, 10); });

  // ---------------------------------------------------------------- Budget approuvé
  const budget = await ONE(`INSERT INTO budgets(club_id,season_id,name,created_by) VALUES ($1,$2,'Budget général',$3) RETURNING id`, [C, season.id, users.finance]);
  const v1 = await ONE(`INSERT INTO budget_versions(budget_id,version_no,status,reason,created_by,submitted_at,approved_by,approved_at) VALUES ($1,1,'approuve','Version initiale (fictive)',$2,'2026-06-20','${users.president}','2026-06-25') RETURNING id`, [budget.id, users.finance]);
  const line = (cat: string, dep: number, perMonth: number[] | number) => months.map((m, i) => ({ cat, dep, m, a: Array.isArray(perMonth) ? perMonth[i] : perMonth }));
  const seasonMonths = (total: number, active: number[]) => months.map((_, i) => (active.includes(i) ? total / active.length : 0));
  const lines = [
    ...line('r:SPON', DC, 150000), ...line('r:SUBV', DA, months.map((_, i) => ([2, 6, 9].includes(i) ? 1000000 : 0))),
    ...line('r:BILL', DC, seasonMonths(360000, [2, 3, 4, 5, 6, 7, 8, 9, 10])), ...line('r:COTI', DA, 10000), ...line('r:MERC', DC, 5000), ...line('r:AUTR', DA, 5000),
    ...line('d:SAL', D1, 240000), ...line('d:PRI', D1, seasonMonths(300000, [2, 3, 4, 5, 6, 7, 8, 9, 10])), ...line('d:REC', D1, months.map((_, i) => (i < 2 ? 75000 : 0))),
    ...line('d:STF', D1, 50000), ...line('d:DEP', D1, seasonMonths(360000, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])), ...line('d:INS', D1, 20000), ...line('d:EQU', D1, months.map((_, i) => (i === 1 ? 120000 : 5000))),
    ...line('d:FOR', DF, 35000), ...line('d:ADM', DA, 15000), ...line('d:MKT', DC, 7500), ...line('d:CMP', D1, 10000), ...line('d:AUT', DA, 5000),
  ];
  for (const l of lines) if (l.a > 0) await Q('INSERT INTO budget_lines(version_id,category_id,department_id,month,amount_cents) VALUES ($1,$2,$3,$4,$5)', [v1.id, cats[l.cat], l.dep, l.m, MAD(l.a)]);

  // ---------------------------------------------------------------- Tiers, comptes, contrats
  const tp = async (name: string, type: string) => (await ONE('INSERT INTO third_parties(club_id,name,type) VALUES ($1,$2,$3) RETURNING id', [C, name, type])).id;
  const T = {
    alpha: await tp('Sponsor Alpha (fictif)', 'sponsor'), beta: await tp('Sponsor Beta (fictif)', 'sponsor'), region: await tp('Conseil régional (fictif)', 'institution'),
    commune: await tp('Commune (fictive)', 'institution'), stade: await tp('Société de gestion du stade (fictive)', 'fournisseur'), bus: await tp('Transport Atlas (fictif)', 'fournisseur'),
    equip: await tp('Équipementier Sud (fictif)', 'fournisseur'), hotel: await tp('Hôtel Océan (fictif)', 'fournisseur'), joueurs: await tp('Joueurs et staff (paie)', 'staff'), divers: await tp('Fournisseurs divers (fictifs)', 'fournisseur'),
  };
  const bank = (await ONE(`INSERT INTO bank_accounts(club_id,name,type,bank_name,opening_date,opening_balance_cents) VALUES ($1,'Banque principale','banque','Banque fictive','2026-07-01',$2) RETURNING id`, [C, MAD(800000)])).id;
  const cash = (await ONE(`INSERT INTO bank_accounts(club_id,name,type,opening_date,opening_balance_cents) VALUES ($1,'Caisse','caisse','2026-07-01',$2) RETURNING id`, [C, MAD(15000)])).id;
  await Q(`INSERT INTO account_restrictions(account_id,amount_cents,reason,start_date) VALUES ($1,$2,'Caution bancaire bloquée (fictive)','2026-07-01')`, [bank, MAD(50000)]);
  const contract = async (type: string, title: string, t: number, dir: string, start: string, end: string, total: number, renewal: string | null = null) =>
    (await ONE(`INSERT INTO contracts(club_id,type,title,third_party_id,direction,start_date,end_date,renewal_date,total_cents,signed_on,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$6,$10) RETURNING id`, [C, type, title, t, dir, start, end, renewal, MAD(total), users.finance])).id;
  const K = {
    alpha: await contract('sponsoring', 'Partenariat maillot — Sponsor Alpha', T.alpha, 'recette', '2026-07-01', '2027-06-30', 1200000, '2027-03-31'),
    beta: await contract('sponsoring', 'Partenariat stade — Sponsor Beta', T.beta, 'recette', '2026-07-01', '2027-06-30', 600000),
    region: await contract('subvention', 'Convention de subvention régionale', T.region, 'recette', '2026-07-01', '2027-06-30', 2000000),
    stade: await contract('fournisseur', 'Location du stade et entretien', T.stade, 'depense', '2026-07-01', '2027-06-30', 240000),
    joueur: await contract('joueur', 'Contrat joueur prêté (fictif)', T.joueurs, 'depense', '2026-07-01', '2026-11-30', 90000),
  };

  // ---------------------------------------------------------------- Recettes et encaissements
  let refN = 0;
  const rev = async (o: { date: string; cat: string; tp?: number; dep: number; planned?: number; due?: number; dueDate?: string; contract?: number; method?: string; receipts?: [string, number, number][] }) => {
    const r = await ONE(`INSERT INTO revenues(club_id,reference,op_date,category_id,third_party_id,department_id,contract_id,planned_cents,due_cents,due_date,payment_method,created_by,validated_by,validated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, [C, `REC-2026-${String(++refN).padStart(4, '0')}`, o.date, cats[o.cat], o.tp ?? null, o.dep, o.contract ?? null,
      o.planned != null ? MAD(o.planned) : null, o.due != null ? MAD(o.due) : null, o.dueDate ?? null, o.method ?? 'Virement', users.finance, o.date < '2026-10-01' ? users.dg : null, o.date < '2026-10-01' ? o.date : null]);
    for (const [d, amt, acc] of o.receipts ?? []) {
      const rr = await ONE('INSERT INTO revenue_receipts(revenue_id,receipt_date,amount_cents,account_id,method,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [r.id, d, MAD(amt), acc, o.method ?? 'Virement', users.finance]);
      if (acc === bank && d < '2026-10-01') await Q(`INSERT INTO bank_movements(account_id,mv_date,label,amount_cents,data_origin,receipt_id,reconciled_by,reconciled_at) VALUES ($1,$2,$3,$4,'import',$5,$6,now())`, [bank, d, `VIR RECU REC-${refN}`, MAD(amt), rr.id, users.finance]);
    }
  };
  for (const [i, m] of ['2026-07', '2026-08', '2026-09', '2026-10'].entries()) {
    await rev({ date: `${m}-01`, cat: 'r:SPON', tp: T.alpha, dep: DC, contract: K.alpha, planned: 100000, due: 100000, dueDate: `${m}-10`, receipts: i < 3 ? [[`${m}-${12 + i}`, 100000, bank]] : [] });
    const coti = 8000 + Math.round(rnd() * 40) * 100;
    await rev({ date: `${m}-01`, cat: 'r:COTI', dep: DA, due: coti, dueDate: `${m}-15`, method: 'Espèces', receipts: i < 3 ? [[`${m}-15`, coti, cash]] : [[`${m}-14`, 6500, cash]] });
  }
  await rev({ date: '2026-07-01', cat: 'r:SPON', tp: T.beta, dep: DC, contract: K.beta, planned: 150000, due: 150000, dueDate: '2026-07-31', receipts: [['2026-08-04', 100000, bank], ['2026-09-08', 50000, bank]] });
  await rev({ date: '2026-10-01', cat: 'r:SPON', tp: T.beta, dep: DC, contract: K.beta, planned: 150000, due: 150000, dueDate: '2026-10-31' });
  await rev({ date: '2026-09-01', cat: 'r:SUBV', tp: T.region, dep: DA, contract: K.region, planned: 1000000, due: 1000000, dueDate: '2026-09-30', receipts: [['2026-10-05', 600000, bank]] });
  await rev({ date: '2027-01-15', cat: 'r:SUBV', tp: T.commune, dep: DA, planned: 1000000 }); // simplement prévue : pas encore exigible
  await rev({ date: '2026-08-20', cat: 'r:MERC', dep: DC, due: 7200, dueDate: '2026-08-20', method: 'Espèces', receipts: [['2026-08-20', 7200, cash]] });

  // ---------------------------------------------------------------- Dépenses et paiements
  let depN = 0;
  const exp = async (o: { date: string; cat: string; tp?: number; dep: number; committed: number; invoiced?: number; invDate?: string; due?: string; contract?: number; youth?: number | null; pays?: [string, number, number][] }) => {
    const e = await ONE(`INSERT INTO expenses(club_id,reference,third_party_id,category_id,department_id,contract_id,youth_category_id,commitment_date,committed_cents,invoiced_cents,invoice_date,due_date,approver_name,created_by,validated_by,validated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'Trésorier Démo',$13,$14,$15) RETURNING id`, [C, `DEP-2026-${String(++depN).padStart(4, '0')}`, o.tp ?? T.divers, cats[o.cat], o.dep, o.contract ?? null, o.youth ?? null, o.date,
      MAD(o.committed), o.invoiced != null ? MAD(o.invoiced) : null, o.invDate ?? null, o.due ?? null, users.finance, o.date < '2026-10-01' ? users.dg : null, o.date < '2026-10-01' ? o.date : null]);
    for (const [d, amt, acc] of o.pays ?? []) {
      const p = await ONE('INSERT INTO expense_payments(expense_id,payment_date,amount_cents,account_id,method,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [e.id, d, MAD(amt), acc, acc === cash ? 'Espèces' : 'Virement', users.finance]);
      if (acc === bank && d < '2026-10-01') await Q(`INSERT INTO bank_movements(account_id,mv_date,label,amount_cents,data_origin,payment_id,reconciled_by,reconciled_at) VALUES ($1,$2,$3,$4,'import',$5,$6,now())`, [bank, d, `VIR EMIS DEP-${depN}`, -MAD(amt), p.id, users.finance]);
    }
    return e.id;
  };
  const yc: Record<string, number> = {};
  for (const [name, a, b] of [['U15', 14, 15], ['U17', 16, 17], ['U19', 18, 19]] as const) yc[name] = (await ONE('INSERT INTO youth_categories(club_id,name,age_min,age_max,department_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [C, name, a, b, DF])).id;
  for (const [i, m] of ['2026-07', '2026-08', '2026-09', '2026-10'].entries()) {
    const next = ['2026-08', '2026-09', '2026-10', '2026-11'][i];
    if (i < 3) {
      await exp({ date: `${m}-01`, cat: 'd:SAL', tp: T.joueurs, dep: D1, committed: 240000, invoiced: 240000, invDate: `${m}-28`, due: `${next}-05`, pays: [[`${next}-04`, 240000, bank]] });
      await exp({ date: `${m}-01`, cat: 'd:STF', tp: T.joueurs, dep: D1, committed: 50000, invoiced: 50000, invDate: `${m}-28`, due: `${next}-05`, pays: [[`${next}-04`, 50000, bank]] });
    } else {
      await exp({ date: `${m}-01`, cat: 'd:SAL', tp: T.joueurs, dep: D1, committed: 240000 });
      await exp({ date: `${m}-01`, cat: 'd:STF', tp: T.joueurs, dep: D1, committed: 50000 });
    }
    await exp({ date: `${m}-01`, cat: 'd:INS', tp: T.stade, dep: D1, contract: K.stade, committed: 20000, invoiced: 20000, invDate: `${m}-05`, due: `${m}-30`, pays: m === '2026-09' || m === '2026-10' ? [] : [[`${m}-25`, 20000, bank]] });
    for (const [cat, amt] of [['U15', 9000], ['U17', 11000], ['U19', 15000]] as const)
      await exp({ date: `${m}-03`, cat: 'd:FOR', dep: DF, youth: yc[cat], committed: amt, invoiced: amt, invDate: `${m}-10`, due: `${m}-25`, pays: i < 3 ? [[`${m}-20`, amt, cash === cash && amt < 10000 ? cash : bank]] : [] });
    await exp({ date: `${m}-02`, cat: 'd:ADM', dep: DA, committed: 14000, invoiced: 13500, invDate: `${m}-12`, due: `${m}-28`, pays: i < 3 ? [[`${m}-27`, 13500, bank]] : [] });
    if (i < 3) await exp({ date: `${m}-05`, cat: 'd:MKT', dep: DC, committed: 6000, invoiced: 6000, invDate: `${m}-08`, due: `${m}-30`, pays: [[`${m}-29`, 6000, bank]] });
  }
  await exp({ date: '2026-07-10', cat: 'd:REC', dep: D1, contract: K.joueur, committed: 90000, invoiced: 90000, invDate: '2026-07-15', due: '2026-08-15', tp: T.joueurs, pays: [['2026-08-14', 90000, bank]] });
  await exp({ date: '2026-08-01', cat: 'd:EQU', tp: T.equip, dep: D1, committed: 135000, invoiced: 135000, invDate: '2026-08-05', due: '2026-09-05', pays: [['2026-09-03', 90000, bank]] });
  for (const [d, amt] of [['2026-08-14', 26000], ['2026-09-12', 38000], ['2026-09-26', 41000], ['2026-10-10', 39000]] as const) {
    await exp({ date: d, cat: 'd:DEP', tp: T.bus, dep: D1, committed: amt * 0.6, invoiced: amt * 0.6, invDate: d, due: d, pays: [[d, amt * 0.6, d < '2026-10-01' ? bank : cash]] });
    await exp({ date: d, cat: 'd:DEP', tp: T.hotel, dep: D1, committed: amt * 0.4, invoiced: amt * 0.4, invDate: d, due: d.slice(0, 8) + '28', pays: d < '2026-10-01' ? [[d.slice(0, 8) + '27', amt * 0.4, bank]] : [] });
  }
  await exp({ date: '2026-09-01', cat: 'd:CMP', dep: D1, committed: 12500, invoiced: 12500, invDate: '2026-09-02', due: '2026-09-15', pays: [['2026-09-14', 12500, bank]] });
  await exp({ date: '2026-09-20', cat: 'd:PRI', tp: T.joueurs, dep: D1, committed: 45000, invoiced: 45000, invDate: '2026-09-30', due: '2026-10-10', pays: [['2026-10-09', 45000, bank]] });
  // Mouvements non rapprochés (relevé importé)
  await Q(`INSERT INTO bank_movements(account_id,mv_date,label,amount_cents,data_origin) VALUES ($1,'2026-09-30','FRAIS TENUE DE COMPTE',$2,'import'), ($1,'2026-09-30','COMMISSION VIREMENTS',$3,'import')`, [bank, -MAD(350), -MAD(180)]);
  for (const m of ['2026-07-01', '2026-08-01', '2026-09-01']) await Q(`INSERT INTO periods(club_id,month,status,updated_by) VALUES ($1,$2,'saisie_complete',$3)`, [C, m, users.finance]);

  // ---------------------------------------------------------------- Sport
  const team = (await ONE('SELECT id FROM teams WHERE club_id=$1 AND is_first_team', [C])).id;
  const comp = (await ONE(`INSERT INTO competitions(club_id,season_id,team_id,name) VALUES ($1,$2,$3,'Championnat (fictif)') RETURNING id`, [C, season.id, team])).id;
  const positions = ['Gardien', 'Défenseur', 'Défenseur', 'Défenseur', 'Milieu', 'Milieu', 'Milieu', 'Attaquant', 'Attaquant'];
  const players: { id: number; academy: boolean }[] = [];
  for (let i = 1; i <= 22; i++) {
    const academy = i % 4 === 0;
    players.push({ id: (await ONE(`INSERT INTO players(club_id,full_name,birth_year,position,team_id,from_academy,joined_on) VALUES ($1,$2,$3,$4,$5,$6,'2026-07-01') RETURNING id`,
      [C, `Joueur fictif ${String(i).padStart(2, '0')}`, 1994 + (i % 12), positions[i % positions.length], team, academy])).id, academy });
  }
  const fixtures: [string, string, boolean, number | null, number | null][] = [
    ['2026-09-06', 'Adversaire A (fictif)', true, 2, 1], ['2026-09-13', 'Adversaire B (fictif)', false, 0, 0], ['2026-09-20', 'Adversaire C (fictif)', true, 1, 2],
    ['2026-09-27', 'Adversaire D (fictif)', false, 3, 1], ['2026-10-04', 'Adversaire E (fictif)', true, 1, 1], ['2026-10-11', 'Adversaire F (fictif)', false, 0, 1], ['2026-10-25', 'Adversaire G (fictif)', true, null, null],
  ];
  for (const [d, opp, home, gf, ga] of fixtures) {
    const m = await ONE('INSERT INTO matches(competition_id,match_date,opponent,home,goals_for,goals_against,minutes_complete) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [comp, d, opp, home, gf, ga, gf != null]);
    if (gf == null) continue;
    const order = [...players].sort(() => rnd() - 0.5);
    for (const [k, p] of order.slice(0, 14).entries()) await Q('INSERT INTO appearances(match_id,player_id,minutes) VALUES ($1,$2,$3)', [m.id, p.id, k < 8 ? 90 : k < 11 ? 70 : 20 + Math.round(rnd() * 15)]);
    const gate = 28000 + Math.round(rnd() * 120) * 100;
    if (home) await rev({ date: d, cat: 'r:BILL', dep: DC, due: gate, dueDate: d, method: 'Espèces', receipts: [[d, gate, cash]] });
  }
  await Q(`INSERT INTO availability(player_id,start_date,end_date,status,medical_note,created_by) VALUES ($1,'2026-10-02',NULL,'indisponible','Note médicale fictive — confidentielle',$3), ($2,'2026-10-12','2026-10-26','suspendu',NULL,$3)`, [players[3].id, players[7].id, users.sport]);

  // ---------------------------------------------------------------- Formation
  for (const [name, id] of Object.entries(yc)) {
    const ids: number[] = [];
    for (let i = 1; i <= 15; i++) ids.push((await ONE(`INSERT INTO players(club_id,full_name,birth_year,youth_category_id,from_academy,joined_on) VALUES ($1,$2,$3,$4,TRUE,'2026-07-01') RETURNING id`, [C, `Jeune fictif ${name}-${String(i).padStart(2, '0')}`, 2007 + Object.keys(yc).indexOf(name) * -2 + 4, id])).id);
    for (const d of ['2026-09-02', '2026-09-09', '2026-09-16', '2026-09-23', '2026-09-30', '2026-10-07', '2026-10-14']) {
      const s = await ONE('INSERT INTO training_sessions(youth_category_id,session_date,theme) VALUES ($1,$2,$3) RETURNING id', [id, d, pick(['Technique', 'Physique', 'Tactique', 'Jeu réduit'])]);
      for (const p of ids) await Q('INSERT INTO attendances(session_id,player_id,present) VALUES ($1,$2,$3)', [s.id, p, rnd() < 0.86]);
    }
    for (const p of ids.slice(0, 5)) await Q(`INSERT INTO evaluations(player_id,eval_date,score,evaluator,comment) VALUES ($1,'2026-09-30',$2,'Éducateur fictif','Évaluation fictive')`, [p, 10 + Math.round(rnd() * 80) / 10]);
    if (name === 'U19') {
      await Q(`INSERT INTO player_moves(player_id,move_date,type,from_label,to_label,notes) VALUES ($1,'2026-09-15','promotion_equipe_premiere','U19','Équipe première','Promotion fictive')`, [ids[0]]);
      await Q('UPDATE players SET team_id=$2 WHERE id=$1', [ids[0], team]);
    }
  }

  // ---------------------------------------------------------------- Gouvernance
  const act = async (title: string, obj: string, resp: string, dec: string, due: string, status: string, corrective = false, done: string | null = null) =>
    Q(`INSERT INTO actions(club_id,title,strategic_objective,responsible,decision_date,due_date,status,is_corrective,completed_at,expected_result,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Résultat attendu fictif',$10)`,
      [C, title, obj, resp, dec, due, status, corrective, done, users.dg]);
  await act('Mettre en place le rapprochement bancaire mensuel', 'Fiabiliser la trésorerie', 'Trésorier Démo', '2026-07-10', '2026-08-31', 'realisee', false, '2026-08-28');
  await act('Renégocier le calendrier de la subvention régionale', 'Sécuriser les ressources', 'Président Démo', '2026-08-05', '2026-09-30', 'en_cours');
  await act('Lancer la recherche de deux partenaires secondaires', 'Réduire la dépendance', 'Secrétaire Général Démo', '2026-07-15', '2026-10-15', 'en_cours');
  await act('Relancer l\'équipementier pour le solde de la facture', 'Maîtriser les dettes', 'Trésorier Démo', '2026-09-10', '2026-09-30', 'planifiee', true);
  await act('Adopter une procédure d\'achat à double signature', 'Conformité des achats', 'Directeur Général Démo', '2026-07-20', '2026-09-15', 'realisee', false, '2026-09-20');
  await act('Définir la politique de formation 2026-2030', 'Valoriser la formation', 'Responsable Formation Démo', '2026-09-01', '2026-12-31', 'en_cours');
  for (const [t, due, sub] of [['Rapport mensuel juillet', '2026-08-10', '2026-08-08'], ['Rapport mensuel août', '2026-09-10', '2026-09-09'], ['Rapport mensuel septembre', '2026-10-10', null], ['Situation trimestrielle au conseil régional', '2026-10-15', '2026-10-15']] as const)
    await Q('INSERT INTO report_obligations(club_id,title,recipient,due_date,submitted_on) VALUES ($1,$2,$3,$4,$5)', [C, t, 'Comité directeur', due, sub]);
  const someExp = await Q('SELECT id, commitment_date FROM expenses WHERE club_id=$1 ORDER BY random() LIMIT 6', [C]);
  for (const [i, e] of someExp.entries()) await Q('INSERT INTO purchase_controls(club_id,expense_id,control_date,compliant,findings,controller) VALUES ($1,$2,$3,$4,$5,$6)', [C, e.id, e.commitment_date, i !== 2, i === 2 ? 'Bon de commande non signé (fictif)' : null, 'Auditeur Démo']);

  // ---------------------------------------------------------------- Objectifs et règles d'alerte (valeurs de DÉMONSTRATION)
  for (const [code, v] of [['F2', 100], ['F3', 100], ['F5', 65], ['F6', 80], ['F8', 50], ['S1', 1.6], ['S3', 15], ['Y2', 85], ['G1', 90], ['G3', 100]] as const)
    await Q(`INSERT INTO kpi_targets(club_id,kpi_code,season_id,target_value,rationale,status,proposed_by,approved_by,approved_at) VALUES ($1,$2,$3,$4,'Objectif de démonstration fictif','approuve',$5,$6,'2026-07-05')`, [C, code, season.id, v, users.finance, users.president]);
  const rule = (type: string, label: string, o: any = {}) => Q(`INSERT INTO alert_rules(club_id,type,label,kpi_code,threshold,comparator,days,priority,responsible_user_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [C, type, label, o.kpi ?? null, o.t ?? null, o.c ?? null, o.d ?? null, o.p ?? 'moyenne', o.u ?? users.finance, users.admin]);
  await rule('tresorerie_min', 'Trésorerie sous le seuil de démonstration (250 000 MAD)', { t: 250000, c: '<', p: 'haute' });
  await rule('depassement_budget', 'Dépassement budgétaire > 10 % (démonstration)', { t: 10, p: 'haute' });
  await rule('creance_echue', 'Créance échue non encaissée', { d: 0, p: 'moyenne' });
  await rule('dette_echue', 'Dette fournisseur échue', { d: 0, p: 'haute' });
  await rule('contrat_echeance', 'Contrat arrivant à échéance (60 jours)', { d: 60, p: 'moyenne', u: users.administratif });
  await rule('action_retard', 'Action du comité en retard', { d: 0, p: 'moyenne', u: users.dg });
  await rule('rapport_retard', 'Rapport mensuel en retard (J+10)', { d: 10, p: 'basse', u: users.dg });
  await rule('ecart_prevision', "Écart défavorable > 15 points sur l'exécution des recettes", { kpi: 'F2', t: 15, p: 'haute' });

  // ---------------------------------------------------------------- Store officiel (fictif), si le schéma contient ce module
  if ((await ONE(`SELECT to_regclass('store_settings') t`)).t) {
    const team: Record<string, { id: number; role: string; name: string }> = {};
    for (const role of ['admin', 'president', 'finance']) team[role] = { ...(await ONE('SELECT id, role, full_name "name" FROM users WHERE id=$1', [users[role]])) } as any;
    for (const [role, name] of [['responsable_store', 'Responsable Store Démo'], ['magasinier', 'Magasinier Démo'], ['vendeur', 'Vendeur Démo']]) team[role] = { id: (await ONE('INSERT INTO users(club_id,email,full_name,role,password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id', [C, `${role}@demo.club`, name, role, pw])).id, role, name };
    await seedDemoStore(C, { bank }, team, rnd);
  }

  await Q(`INSERT INTO audit_log(club_id,user_label,action,entity,reason) VALUES ($1,'script','seed','clubs','Création du jeu de démonstration fictif')`, [C]);

  return { created: true, clubId: C };
}
