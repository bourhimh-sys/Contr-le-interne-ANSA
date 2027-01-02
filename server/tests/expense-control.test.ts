// Contrôle des dépenses : valider avant de payer, par une autre personne ; l'administrateur a accès à tout, avec trace.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { pool, migrate, q, one } from '../src/db/index.js';
import { createApp, createClubWithAdmin } from '../src/app.js';
import { resetDeletionCache } from '../src/lib/deletion.js';
import { addDays, monthStart, todayCasablanca } from '../src/lib/kpi-core.js';

const app = createApp(); const PW = 'MotDePasse2026'; const today = todayCasablanca(); const A: Record<string, ReturnType<typeof request.agent>> = {}; let cat: number, cat2: number, bank: number, season: number;
const ok = (r: any, s = 200) => { expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(s); return r.body; }; const login = async (email: string) => { const a = request.agent(app); ok(await a.post('/api/auth/login').send({ email, password: PW })); return a; };
const spend = async (who: string, committed_cents: number, x: any = {}) => ok(await A[who].post('/api/expenses').send({ commitment_date: today, committed_cents, category_id: cat, ...x }), 201); const pay = (who: string, id: number, amount_cents: number, x: any = {}) => A[who].post(`/api/expenses/${id}/payments`).send({ payment_date: today, amount_cents, account_id: bank, ...x });
const act = (who: string, id: number, what: string, b: any = {}) => A[who].post(`/api/expenses/${id}/${what}`).send(b); const rules = (x: any) => A.admin.put('/api/expense-rules').send({ validation: true, validation_from_cents: 0, receipt_from_cents: null, ...x }); const last = (id: number) => one<any>(`SELECT action, user_label, after, reason FROM audit_log WHERE entity='expenses' AND entity_id=$1 ORDER BY id DESC LIMIT 1`, [String(id)]);
const paid = async (id: number) => (await one<any>('SELECT COALESCE(SUM(amount_cents),0)::int n FROM expense_payments WHERE expense_id=$1', [id]))!.n;
beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); resetDeletionCache(); await migrate(false); await createClubWithAdmin({ club_name: 'Club Contrôle', level: 'amateur', admin_email: 'admin@x.test', admin_name: 'Admin', admin_password: PW }); A.admin = await login('admin@x.test');
  for (const r of ['finance', 'dg', 'president', 'auditeur', 'responsable_store', 'tresorier']) { ok(await A.admin.post('/api/users').send({ email: `${r}@x.test`, full_name: `U ${r}`, role: r, password: PW }), 201); A[r] = await login(`${r}@x.test`); }
  const c = (await A.admin.get('/api/categories')).body.filter((x: any) => x.kind === 'depense'); cat = c[0].id; cat2 = c[1].id; bank = ok(await A.admin.post('/api/accounts').send({ name: 'Banque', type: 'banque', opening_date: addDays(today, -60), opening_balance_cents: 1000000 }), 201).id;
  season = ok(await A.admin.post('/api/seasons').send({ label: 'Saison test', start_date: addDays(monthStart(today), -61), end_date: addDays(today, 200), status: 'ouverte' }), 201).id; ok(await A.admin.post('/api/school/setup').send({ start_date: addDays(today, -60) })); ok(await A.admin.post('/api/store/setup').send({ start_date: addDays(today, -60), bank_account_id: bank }), 201);
});
afterAll(async () => { await pool.end(); });

describe('Saisir, valider, payer', () => {
  it('non validée : pas de paiement ; la personne qui a saisi ne valide pas ; une autre valide, puis le paiement passe', async () => {
    const e = await spend('finance', 50000); let r = await pay('finance', e.id, 50000); expect(r.status).toBe(409); expect(r.body.details.code).toBe('validation_requise'); r = await act('finance', e.id, 'validate'); expect(r.status).toBe(403); expect(r.body.error).toMatch(/autre personne/); expect((await act('president', e.id, 'validate')).status).toBe(403);
    expect(await paid(e.id)).toBe(0); ok(await act('dg', e.id, 'validate')); ok(await pay('finance', e.id, 50000), 201); expect(await paid(e.id)).toBe(50000); const d = ok(await A.finance.get(`/api/expenses/${e.id}`)); expect(d).toMatchObject({ status: 'engagee' === d.status ? 'engagee' : d.status, needs_validation: false, validated_by_name: 'U dg', created_by_name: 'U finance' });
  });
  it('l’administrateur désigne qui valide', async () => {
    const u = (await A.admin.get('/api/users')).body.find((x: any) => x.role === 'president'); const roles = (await A.admin.get('/api/roles')).body.find((x: any) => x.value === 'president').permissions; ok(await A.admin.put(`/api/users/${u.id}`).send({ permissions: [...roles, 'finance.validate'] })); const e = await spend('finance', 1000); ok(await act('president', e.id, 'validate'));
  });
  it('l’administrateur a accès à tout : il valide et paie ses propres saisies, avec une trace', async () => {
    const e = await spend('admin', 20000); ok(await pay('admin', e.id, 20000), 201); const t = await one<any>(`SELECT after, reason, user_label FROM audit_log WHERE entity='expenses' AND entity_id=$1 AND action='validate'`, [String(e.id)]); expect(t!.after.auto_validation).toBe(true); expect(t!.reason).toMatch(/moment du paiement.*administrateur qui l’a saisie/); expect((await one<any>('SELECT validated_by FROM expenses WHERE id=$1', [e.id]))!.validated_by).not.toBeNull();
  });
  it('refus motivé : impayable, corrigée puis de nouveau soumise', async () => {
    const e = await spend('finance', 30000); expect((await act('dg', e.id, 'reject', { reason: 'non' })).status).toBe(400); ok(await act('dg', e.id, 'reject', { reason: 'Devis manquant' })); expect((await last(e.id))).toMatchObject({ action: 'reject', reason: 'Devis manquant' }); expect((await pay('finance', e.id, 100)).body.error).toMatch(/refusée/);
    let p = ok(await A.dg.get('/api/expenses/pending')); expect(p.rejected).toBe(1); expect(p.rows.find((x: any) => x.id === e.id)).toMatchObject({ reject_reason: 'Devis manquant', rejected_by_name: 'U dg' }); ok(await A.finance.put(`/api/expenses/${e.id}`).send({ commitment_date: today, committed_cents: 25000, category_id: cat })); p = ok(await A.dg.get('/api/expenses/pending')); expect(p.rejected).toBe(0); expect(p.rows.find((x: any) => x.id === e.id)).toMatchObject({ amount_cents: 25000, can_validate: true }); expect((ok(await A.finance.get('/api/expenses/pending'))).rows.find((x: any) => x.id === e.id).can_validate).toBe(false);
  });
  it('facture reçue après validation : acquise jusqu’au montant validé, à revalider au-delà ; montant engagé protégé', async () => {
    const e = await spend('finance', 40000); ok(await act('dg', e.id, 'validate')); const b = { commitment_date: today, committed_cents: 40000, category_id: cat, invoice_date: today, due_date: today }; expect(ok(await A.finance.put(`/api/expenses/${e.id}`).send({ ...b, invoiced_cents: 39000 })).validated_at).not.toBeNull(); expect((await A.finance.put(`/api/expenses/${e.id}`).send({ ...b, committed_cents: 90000, invoiced_cents: 39000 })).status).toBe(403);
    expect(ok(await A.finance.put(`/api/expenses/${e.id}`).send({ ...b, invoiced_cents: 45000 })).validated_at).toBeNull(); expect((await pay('finance', e.id, 45000)).status).toBe(409);
  });
});
describe('Solde, pièce, budget, seuils', () => {
  it('solde insuffisant : refusé ; l’administrateur doit confirmer', async () => {
    const e = await spend('finance', 5000000); ok(await act('dg', e.id, 'validate')); expect((await pay('finance', e.id, 5000000)).body.details.code).toBe('solde_insuffisant'); const r = await pay('admin', e.id, 5000000); expect(r.body.details.code).toBe('confirmation'); expect(r.body.error).toMatch(/Solde insuffisant/); expect(await paid(e.id)).toBe(0); ok(await pay('admin', e.id, 5000000, { confirm: true }), 201);
    expect((await one<any>(`SELECT COUNT(*)::int n FROM audit_log WHERE action='paiement_sans_solde'`))!.n).toBe(1); await q('DELETE FROM expense_payments WHERE expense_id=$1', [e.id]);
  });
  it('deux paiements simultanés ne dépassent ni la dépense ni le solde', async () => { const e = await spend('finance', 600000, { category_id: cat2 }); ok(await act('dg', e.id, 'validate')); const r = await Promise.all([pay('finance', e.id, 400000), pay('finance', e.id, 400000)]); expect(r.map((x) => x.status).filter((s) => s === 201).length).toBe(1); expect(await paid(e.id)).toBe(400000); });
  it('pièce obligatoire à partir d’un montant ; en dessous du seuil, pas de validation', async () => {
    expect((await A.finance.put('/api/expense-rules').send({ validation: false, validation_from_cents: 0 })).status).toBe(403); ok(await rules({ validation_from_cents: 10000, receipt_from_cents: 50000 })); const s = await spend('finance', 9900); ok(await pay('finance', s.id, 9900), 201);
    const e = await spend('finance', 60000); const r = await act('dg', e.id, 'validate'); expect(r.body.details.code).toBe('piece_manquante'); expect((await act('admin', e.id, 'validate')).body.details.code).toBe('confirmation'); const f = ok(await A.finance.post('/api/attachments').attach('file', Buffer.from('%PDF-1.4 f'), { filename: 'f.pdf', contentType: 'application/pdf' }), 201); ok(await A.finance.put(`/api/expenses/${e.id}`).send({ commitment_date: today, committed_cents: 60000, category_id: cat, attachment_id: f.id })); ok(await act('dg', e.id, 'validate')); ok(await rules({}));
  });
  it('budget : disponible affiché à la saisie, dépassement à confirmer par la personne qui valide', async () => {
    const line = [{ category_id: cat2, month: monthStart(today), amount_cents: 700000 }]; ok(await A.admin.post('/api/budgets').send({ season_id: season, name: 'Budget test' }), 201); const v = (await one<any>('SELECT id FROM budget_versions'))!.id; expect(ok(await A.finance.get(`/api/expenses/budget-check?category_id=${cat2}&date=${today}&amount_cents=1`)).budget_cents).toBeNull(); ok(await A.admin.put(`/api/budget-versions/${v}/lines`).send({ lines: line })); ok(await A.admin.post(`/api/budget-versions/${v}/submit`)); ok(await A.admin.post(`/api/budget-versions/${v}/approve`));
    expect(ok(await A.finance.get(`/api/expenses/budget-check?category_id=${cat2}&date=${today}&amount_cents=150000`))).toEqual({ budget_cents: 700000, engaged_cents: 600000, left_cents: 100000, over: true }); const e = await spend('finance', 150000, { category_id: cat2 }); const r = await act('dg', e.id, 'validate'); expect(r.body.details.code).toBe('confirmation'); expect(r.body.error).toMatch(/Budget dépassé de 500,00 MAD/); ok(await act('dg', e.id, 'validate', { confirm: true })); expect((await last(e.id))!.reason).toMatch(/Budget dépassé/);
  });
  it('achats du Store : même règle, quel que soit l’écran de paiement', async () => {
    const o = ok(await A.responsable_store.post('/api/store/simple/bons').send({ date: today, supplier: 'Fournisseur', vat_rate: 0, lines: [{ new_product: { name: 'Plot', category: 'Divers' }, space: 'premiere', qty: 10, unit_cost_cents: 1000 }] }), 201); const go = (who: string) => A[who].post(`/api/store/purchase-orders/${o.id}/payments`).send({ amount_cents: 5000, account_id: bank }); expect((await go('tresorier')).body.details.code).toBe('validation_requise');
    const p = ok(await A.dg.get('/api/expenses/pending')).rows.find((x: any) => x.reference.includes(o.number)); expect(p).toMatchObject({ amount_cents: 10000, can_validate: true }); ok(await act('dg', p.id, 'validate', { confirm: true })); ok(await go('tresorier')); ok(await A.responsable_store.post(`/api/store/simple/bons/${o.id}/deliver`).send({ date: today, invoice_no: 'F1', lines: [{ order_line_id: o.lines[0].id, qty: 10 }] })); ok(await go('tresorier')); expect(await paid(p.id)).toBe(10000);
  });
});
