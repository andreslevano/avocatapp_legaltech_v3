// Empresa phase 2 — credits from billing (D2), signatures (D3), Estudiante (D4), seats (D6).
import { expect, test } from '@playwright/test';
import {
  addMonths, allowanceFor, contextFor, periodAt, planSignatureUse, rollPeriod, withRoll, LEGACY_AUTOSERVICIO_MONTHLY,
  type Account, type Bucket, type SignaturePack,
} from '@/lib/credits/core';
import { monthlySendsFor, negocioFromMembers, planById, SEATS, seatsFaq, SIGNATURE, teamMonthly, PRICES, pricingFaqs, CREDIT_COSTS } from '@/lib/pricing';

const DAY = 86_400_000;
const ANCHOR = Date.UTC(2026, 0, 15, 10);   // subscribed 15 Jan 2026, 10:00 UTC
const acc = (p: Partial<Account> = {}): Account => ({
  subjectId: 'u_x', monthly: 600, fairUse: true, planId: 'abogado', anchor: ANCHOR,
  periodStart: null, periodEnd: null, usedThisPeriod: 0, overageThisPeriod: 0, ...p,
});
const paid = (item: string, status = 'active', extra: object = {}) => ({ plan: 'Abogados', billing: { item, status, anchor: ANCHOR, country: 'ES', ...extra }, accessAllowed: true });

test('grant math per plan: the catalogue allowance, granted only while active / trialing', () => {
  for (const id of ['estudiante', 'particular', 'abogado', 'empresa-inicial', 'empresa-negocio'] as const) {
    const c = contextFor(paid(id));
    expect(c.allowance.monthly, id).toBe(planById(id).creditsPerMonth);
    expect(c.grantPlan, id).toBe(true);
    expect(c.anchor).toBe(ANCHOR);
  }
  expect(planById('estudiante').creditsPerMonth).toBe(60);                       // D4
  expect(contextFor(paid('abogado', 'trialing')).grantPlan).toBe(true);
  expect(contextFor(paid('abogado', 'past_due'))).toMatchObject({ grantPlan: false, allowance: { monthly: 600 } });
  expect(contextFor({ ...paid('abogado', 'canceled'), accessAllowed: false }).allowance.monthly).toBeNull();
  expect(contextFor(paid('empresa-medida')).allowance.monthly).toBeNull();     // by contract
  // Legacy grandfathered Abogado: calendar months, lazy grants.
  expect(contextFor({ plan: 'Abogados', accessAllowed: true })).toMatchObject({ anchor: null, grantPlan: true, allowance: { monthly: 600 } });
  // Legacy Autoservicio subscription: 100 per cycle, only while paid.
  expect(allowanceFor({ plan: 'Autoservicio', billing: { status: 'active' }, accessAllowed: true }).monthly).toBe(LEGACY_AUTOSERVICIO_MONTHLY);
  expect(contextFor({ plan: 'Autoservicio', billing: { status: 'past_due', anchor: ANCHOR }, accessAllowed: true }).grantPlan).toBe(false);
});

test('annual plans get 12 monthly grants on the anniversary day, never 12 months at once (D2)', () => {
  let a = acc({ monthly: 8000, fairUse: false, planId: 'empresa-negocio' });
  let buckets: Bucket[] = [];
  const grants: string[] = [];
  for (let day = 0; day < 366; day++) {
    const now = ANCHOR + day * DAY + 3 * 3_600_000;   // the daily job, any hour
    const r = rollPeriod(a, buckets, now, { grantPlan: true, anchor: ANCHOR });
    if (r.rolled) {
      grants.push(new Date(r.account.periodStart!).toISOString().slice(0, 10));
      expect(r.created.find(b => b.source === 'plan')?.amount).toBe(8000);
    }
    a = r.account; buckets = withRoll(buckets, r);
  }
  expect(grants.length).toBe(13);   // 15 Jan 2026 … 15 Jan 2027
  expect(grants.slice(0, 3)).toEqual(['2026-01-15', '2026-02-15', '2026-03-15']);
  // Running the job twice on the same day grants nothing more.
  expect(rollPeriod(a, buckets, a.periodStart! + DAY, { grantPlan: true, anchor: ANCHOR }).rolled).toBe(false);
  // Anchor on the 31st: February clamps to the 28th.
  const p = periodAt(Date.UTC(2026, 1, 28, 12), Date.UTC(2026, 0, 31));
  expect(p.start).toBe(Date.UTC(2026, 1, 28));
  expect(addMonths(Date.UTC(2026, 0, 31), 2)).toBe(Date.UTC(2026, 2, 31));
});

test('rollover cap with anniversary periods; past_due rolls over but grants nothing new', () => {
  const p = periodAt(ANCHOR + 10 * DAY, ANCHOR);
  const a = acc({ periodStart: p.start, periodEnd: p.end, usedThisPeriod: 100 });
  const plan: Bucket = { id: 'plan_a', source: 'plan', amount: 600, remaining: 500, grantedAt: p.start, expiresAt: p.end };
  const next = rollPeriod(a, [plan], p.end + DAY, { grantPlan: true, anchor: ANCHOR });
  expect(next.created.map(b => [b.source, b.amount])).toEqual([['rollover', 500], ['plan', 600]]);   // ≤ 2 × 600
  const unpaid = rollPeriod(a, [plan], p.end + DAY, { grantPlan: false, anchor: ANCHOR });
  expect(unpaid.created.map(b => b.source)).toEqual(['rollover']);
});

test('subscribing re-anchors: the calendar month closes (no rollover) and the plan grant starts now', () => {
  const cal = periodAt(Date.UTC(2026, 10, 1));
  const a = acc({ anchor: null, periodStart: cal.start, periodEnd: cal.end });
  const lazy: Bucket = { id: 'plan_2026-11-01', source: 'plan', amount: 600, remaining: 420, grantedAt: cal.start, expiresAt: cal.end };
  const sub = Date.UTC(2026, 10, 20, 9);
  const r = rollPeriod(a, [lazy], sub + 1000, { grantPlan: true, anchor: sub });
  expect(r.rolled).toBe(true);
  expect(r.closed).toEqual(['plan_2026-11-01']);
  expect(r.created.map(b => b.source)).toEqual(['plan']);
  expect(r.account).toMatchObject({ anchor: sub, periodStart: sub, periodEnd: addMonths(sub, 1), usedThisPeriod: 0 });
});

test('signatures (D3): allowance first, then the oldest live pack; never credits; shadow never blocks', () => {
  const now = Date.UTC(2026, 10, 27);
  const packs: SignaturePack[] = [
    { id: 'new', amount: 5, remaining: 5, grantedAt: now - DAY, expiresAt: now + 300 * DAY },
    { id: 'old', amount: 5, remaining: 2, grantedAt: now - 100 * DAY, expiresAt: now + 200 * DAY },
    { id: 'dead', amount: 5, remaining: 5, grantedAt: now - 400 * DAY, expiresAt: now - DAY },
  ];
  expect(planSignatureUse({ allowance: 5, used: 4, packs, now, mode: 'enforce' })).toEqual({ ok: true, source: 'allowance', usedAfter: 5, wouldBlock: false });
  expect(planSignatureUse({ allowance: 5, used: 5, packs, now, mode: 'enforce' })).toMatchObject({ ok: true, source: 'pack', packId: 'old' });
  expect(planSignatureUse({ allowance: 5, used: 5, packs: [packs[2]], now, mode: 'enforce' })).toEqual({ ok: false, reason: 'signature_quota', allowance: 5, used: 5 });
  expect(planSignatureUse({ allowance: 5, used: 5, packs: [], now, mode: 'shadow' })).toMatchObject({ ok: true, source: 'none', wouldBlock: true });
  expect(planSignatureUse({ allowance: 5, used: 5, packs: [], now, mode: 'enforce', exempt: true }).ok).toBe(true);
  expect(planSignatureUse({ allowance: null, used: 0, packs: [], now, mode: 'enforce' }).ok).toBe(false);   // no plan sends
  // No credit path for extra sends any more.
  expect(CREDIT_COSTS.some(c => (c.id as string) === 'firma-extra')).toBe(false);
  expect(SIGNATURE.pack).toMatchObject({ id: 'firmas5', sends: 5, prices: { ES: 14.9 } });
  expect(pricingFaqs('ES').find(f => f.q === '¿Qué pasa al agotar el cupo de firmas?')!.a).toContain('14,90');
});

test('LATAM allowance = ⌊ES / 2⌋, at least 1 where the plan has signatures', () => {
  expect(monthlySendsFor('abogado', 'ES')).toBe(5);
  expect(monthlySendsFor('abogado', 'CL')).toBe(2);
  expect(monthlySendsFor('particular', 'MX')).toBe(1);
  expect(monthlySendsFor('empresa-negocio', 'PE')).toBe(30);
  expect(monthlySendsFor('estudiante', 'CO')).toBeNull();
  expect(contextFor(paid('abogado', 'active', { country: 'CL' })).sendsAllowance).toBe(2);
});

test('extra members (D6): price, maximum, and from how many members Negocio is the better choice', () => {
  expect(SEATS['empresa-inicial']).toMatchObject({ included: 3, max: 6, extra: { ES: 59 } });
  expect(teamMonthly('empresa-inicial', 3)).toBe(PRICES.ES['empresa-inicial'].monthly);
  expect(teamMonthly('empresa-inicial', 6)).toBe(179 + 3 * 59);
  expect(teamMonthly('empresa-inicial', 7)).toBeNull();
  expect(teamMonthly('empresa-negocio', 20)).toBe(490 + 10 * 49);
  expect(negocioFromMembers('ES')).toBe(7);   // 6 members on Inicial (356 €) still beat Negocio (490 €)
  expect(seatsFaq('ES')).toContain('A partir de 7 usuarios te conviene Empresa Negocio');
  expect(seatsFaq('CL')).toBe('Pasa a Empresa Negocio o habla con ventas para un plan a medida.');
});
