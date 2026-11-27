import { expect, test } from '@playwright/test';
import {
  addMonths, allowanceFor, applyParts, balanceOf, idempotencyOutcome, parseMode, periodAt, planConsume, planRefund,
  rollPeriod, spendOrder, viewOf, withRoll, welcomeExpiry, type Account, type Bucket,
} from '@/lib/credits/core';
import { actionCost, CREDIT_ACTIONS, CREDIT_COSTS, FAIR_USE, pricingFaqs } from '@/lib/pricing';

const DAY = 86_400_000;
const NOV = Date.UTC(2026, 10, 1);   // 1 Nov 2026
const DEC = Date.UTC(2026, 11, 1);
const JAN = Date.UTC(2027, 0, 1);
const MID_NOV = NOV + 14 * DAY;

const acc = (p: Partial<Account> = {}): Account => ({
  subjectId: 'u_x', monthly: 600, fairUse: true, planId: 'abogado',
  periodStart: NOV, periodEnd: DEC, usedThisPeriod: 0, overageThisPeriod: 0, ...p,
});
const bucket = (id: string, source: Bucket['source'], remaining: number, p: Partial<Bucket> = {}): Bucket => ({
  id, source, amount: remaining, remaining, grantedAt: NOV, expiresAt: DEC, ...p,
});

test('D8 costs in the engine match the public table', () => {
  for (const c of CREDIT_COSTS) if (c.id in CREDIT_ACTIONS) expect(actionCost(c.id as keyof typeof CREDIT_ACTIONS)).toBe(c.credits);
  expect(actionCost('consulta')).toBe(1);
  expect(actionCost('documento')).toBe(3);
  expect(actionCost('analisis')).toBe(5);
  expect(actionCost('consulta') + actionCost('consulta-documento')).toBe(actionCost('documento'));
  expect(actionCost('solicitud-datos')).toBe(0);
  expect(actionCost('negociacion-ronda')).toBe(0);
});

test('mode defaults to shadow', () => {
  expect(parseMode(undefined)).toBe('shadow');
  expect(parseMode('ENFORCE')).toBe('enforce');
  expect(parseMode('off')).toBe('off');
  expect(parseMode('nonsense')).toBe('shadow');
});

test('D1 spend order: plan → rollover → welcome → grant → packs, oldest first; expired skipped', () => {
  const now = MID_NOV;
  const bs = [
    bucket('pack-new', 'pack', 30, { grantedAt: NOV + DAY, expiresAt: null }),
    bucket('pack-old', 'pack', 30, { grantedAt: NOV - 30 * DAY, expiresAt: null }),
    bucket('welcome', 'welcome', 20, { expiresAt: welcomeExpiry(NOV) }),
    bucket('roll', 'rollover', 50),
    bucket('plan', 'plan', 10),
    bucket('expired-pack', 'pack', 99, { expiresAt: NOV + DAY }),
    bucket('grant', 'grant', 5, { grantedAt: NOV + 2 * DAY, expiresAt: null }),
  ];
  expect(spendOrder(bs, now).map(b => b.id)).toEqual(['plan', 'roll', 'welcome', 'grant', 'pack-old', 'pack-new']);
  expect(balanceOf(bs, now)).toBe(10 + 50 + 20 + 5 + 30 + 30);
  const d = planConsume({ account: acc(), buckets: bs, cost: 75, now, mode: 'enforce' });
  expect(d.ok && d.breakdown).toEqual([
    { bucketId: 'plan', source: 'plan', amount: 10 },
    { bucketId: 'roll', source: 'rollover', amount: 50 },
    { bucketId: 'welcome', source: 'welcome', amount: 15 },
  ]);
});

test('welcome and packs expire after 12 months', () => {
  const t = Date.UTC(2026, 10, 27);
  expect(welcomeExpiry(t)).toBe(Date.UTC(2027, 10, 27));
  const b = bucket('w', 'welcome', 20, { expiresAt: welcomeExpiry(t) });
  expect(balanceOf([b], welcomeExpiry(t) - 1)).toBe(20);
  expect(balanceOf([b], welcomeExpiry(t))).toBe(0);
});

test('periods: calendar months without anchor, anniversary with one (clamped)', () => {
  expect(periodAt(MID_NOV)).toEqual({ start: NOV, end: DEC });
  const anchor = Date.UTC(2026, 0, 31);
  expect(addMonths(anchor, 1)).toBe(Date.UTC(2026, 1, 28));
  const p = periodAt(Date.UTC(2026, 2, 5), anchor);
  expect(p).toEqual({ start: Date.UTC(2026, 1, 28), end: Date.UTC(2026, 2, 31) });
  expect(periodAt(anchor - DAY, anchor).start).toBe(anchor);
});

test('rollover: one month at most, capped at 2× the allowance, nothing across a gap', () => {
  // 400 left of November's 600 → all of it rolls into December (cap = 600).
  const r = rollPeriod(acc({ usedThisPeriod: 200 }), [bucket('plan_2026-11-01', 'plan', 400)], DEC + DAY);
  expect(r.rolled).toBe(true);
  expect(r.account).toMatchObject({ periodStart: DEC, periodEnd: JAN, usedThisPeriod: 0, overageThisPeriod: 0 });
  expect(r.closed).toEqual(['plan_2026-11-01']);
  expect(r.created).toEqual([
    expect.objectContaining({ id: 'rollover_2026-12-01', source: 'rollover', amount: 400, expiresAt: JAN }),
    expect.objectContaining({ id: 'plan_2026-12-01', source: 'plan', amount: 600, expiresAt: JAN }),
  ]);
  // Cap: plan + rollover ≤ 2 × monthly.
  const big = rollPeriod(acc({ monthly: 100 }), [bucket('p', 'plan', 100, { amount: 100 })], DEC);
  const total = big.created.reduce((n, b) => n + b.amount, 0);
  expect(total).toBeLessThanOrEqual(200);
  // December's rollover expires with December: it never rolls twice.
  const dec = withRoll([bucket('plan_2026-11-01', 'plan', 400)], r);
  const jan = rollPeriod(r.account, dec, JAN + DAY);
  expect(jan.created.find(b => b.source === 'rollover')?.amount).toBe(600); // only December's unused plan credits (capped)
  // Gap: last active in November, back in January → no rollover.
  const gap = rollPeriod(acc(), [bucket('plan_2026-11-01', 'plan', 400)], JAN + DAY);
  expect(gap.created.map(b => b.source)).toEqual(['plan']);
  // Same period: nothing to do.
  expect(rollPeriod(acc(), [], MID_NOV).rolled).toBe(false);
  // Without lazy grants (phase 2 billing grants) only the rollover is created.
  expect(rollPeriod(acc(), [bucket('plan_2026-11-01', 'plan', 10)], DEC, { grantPlan: false }).created.map(b => b.source)).toEqual(['rollover']);
});

test('D7 fair use: warn at 80 %, 20 % overage once every bucket (packs too) is empty, then blocked', () => {
  const a = acc({ usedThisPeriod: 470 });
  const warn = planConsume({ account: a, buckets: [bucket('plan', 'plan', 130)], cost: 10, now: MID_NOV, mode: 'enforce' });
  expect(warn.ok && warn.warn).toBe(true);                                          // 480 / 600 = 80 %
  // Packs are spent before overage (C3).
  const withPack = planConsume({ account: acc({ usedThisPeriod: 600 }), buckets: [bucket('pk', 'pack', 30, { expiresAt: null })], cost: 5, now: MID_NOV, mode: 'enforce' });
  expect(withPack.ok && withPack.overage).toBe(0);
  // Empty: up to 120 credits of overage.
  const over = planConsume({ account: acc({ usedThisPeriod: 600, overageThisPeriod: 117 }), buckets: [], cost: 3, now: MID_NOV, mode: 'enforce' });
  expect(over.ok && over.overage).toBe(3);
  const blocked = planConsume({ account: acc({ usedThisPeriod: 600, overageThisPeriod: 118 }), buckets: [], cost: 3, now: MID_NOV, mode: 'enforce' });
  expect(blocked).toEqual({ ok: false, reason: 'insufficient', balance: 0, cost: 3, overageLeft: 2 });
  expect(FAIR_USE.overage * 600).toBe(120);
  // Plans without fair use: no overage.
  const par = planConsume({ account: acc({ fairUse: false, monthly: 60 }), buckets: [bucket('p', 'plan', 1)], cost: 3, now: MID_NOV, mode: 'enforce' });
  expect(par.ok).toBe(false);
});

test('shadow never blocks; exempt and partial never block; enforce does', () => {
  const base = { account: acc({ fairUse: false }), buckets: [bucket('p', 'plan', 2)], cost: 5, now: MID_NOV };
  const shadow = planConsume({ ...base, mode: 'shadow' });
  expect(shadow).toMatchObject({ ok: true, wouldBlock: true, uncovered: 3, balanceAfter: 0 });
  expect(planConsume({ ...base, mode: 'enforce' }).ok).toBe(false);
  expect(planConsume({ ...base, mode: 'enforce', exempt: true })).toMatchObject({ ok: true, wouldBlock: true });
  expect(planConsume({ ...base, mode: 'enforce', allowPartial: true })).toMatchObject({ ok: true, uncovered: 3 });
});

test('idempotency: a key charges once; a refunded charge may be charged again', () => {
  expect(idempotencyOutcome(null)).toBe('new');
  expect(idempotencyOutcome({ status: 'charged' })).toBe('duplicate');
  expect(idempotencyOutcome({ status: 'shadow' })).toBe('duplicate');
  expect(idempotencyOutcome({ status: 'refunded' })).toBe('recharge');
});

test('refund: back to the same buckets; expired ones come back as a 30-day grant', () => {
  const bs = [bucket('plan', 'plan', 0, { amount: 600 }), bucket('pk', 'pack', 10, { amount: 30, expiresAt: null }), bucket('old', 'welcome', 0, { amount: 20, expiresAt: NOV + DAY })];
  const parts = [
    { bucketId: 'plan', source: 'plan' as const, amount: 2 },
    { bucketId: 'old', source: 'welcome' as const, amount: 1 },
  ];
  const r = planRefund(parts, bs, MID_NOV, 'L1');
  expect(r.updates.get('plan')).toBe(2);
  expect(r.created).toEqual([expect.objectContaining({ id: 'refund_L1', source: 'grant', amount: 1, expiresAt: MID_NOV + 30 * DAY })]);
  expect(r.restored).toBe(3);
  // Never above the bucket's amount.
  expect(applyParts([bucket('x', 'pack', 29, { amount: 30 })], [{ bucketId: 'x', source: 'pack', amount: 5 }], 1).get('x')).toBe(30);
});

test('allowance: Abogado / Empresa tiers with access; Particular and Estudiante only with a paid v4 subscription', () => {
  expect(allowanceFor({ plan: 'Abogados', accessAllowed: true })).toEqual({ monthly: 600, fairUse: true, planId: 'abogado' });
  expect(allowanceFor({ plan: 'Abogados', planTier: 'EmpresaNegocio', accessAllowed: true })).toMatchObject({ monthly: 8000, fairUse: false });
  expect(allowanceFor({ plan: 'Abogados', planTier: 'EmpresaMedida', accessAllowed: true }).monthly).toBeNull();
  expect(allowanceFor({ plan: 'Abogados', accessAllowed: false }).monthly).toBeNull();
  expect(allowanceFor({ plan: 'Autoservicio', accessAllowed: true }).monthly).toBeNull();
  expect(allowanceFor({ plan: 'Autoservicio', billing: { item: 'particular', status: 'active' }, accessAllowed: true }).monthly).toBe(60);
  expect(allowanceFor({ plan: 'Estudiantes', accessAllowed: true }).monthly).toBeNull();
});

test('view: previews the next period without writing; next expiry of packs / welcome', () => {
  const v = viewOf(acc({ usedThisPeriod: 590 }), [bucket('plan_2026-11-01', 'plan', 10), bucket('w', 'welcome', 20, { expiresAt: welcomeExpiry(NOV) })], DEC + DAY);
  expect(v).toMatchObject({ used: 0, monthly: 600, periodEnd: JAN, warn: false });
  expect(v.bySource).toMatchObject({ plan: 600, rollover: 10, welcome: 20 });
  expect(v.nextExpiry).toEqual({ amount: 20, at: welcomeExpiry(NOV) });
  const fresh = viewOf({ ...acc(), periodStart: null, periodEnd: null }, [], MID_NOV);
  expect(fresh.balance).toBe(600);
});

test('FAQ says exactly the D1 rules', () => {
  const faq = pricingFaqs('ES').find(f => f.q === '¿Los créditos caducan?')!.a;
  expect(faq).toContain('solo un mes');
  expect(faq).toContain('doble');
  expect(faq).toContain('12 meses');
  expect(pricingFaqs('ES').some(f => f.q === '¿En qué orden se gastan los créditos?')).toBe(true);
});
