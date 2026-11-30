// Stripe webhook → credits (functions/src/credit-grants.ts): pack inbox rows and subscription fields.
import { expect, test } from '@playwright/test';
import { inboxEntryFor, isPackSession, isV4Subscription, PACKS, subscriptionFields } from '../../functions/src/credit-grants';
import { PACK_CREDITS, SIGNATURE } from '@/lib/pricing';

test('pack table = catalogue', () => {
  expect(PACKS.pack30).toEqual({ kind: 'credits', amount: PACK_CREDITS });
  expect(PACKS[SIGNATURE.pack.id]).toEqual({ kind: 'signatures', amount: SIGNATURE.pack.sends });
});

test('paid pack checkout → one inbox row keyed by the session (idempotent)', () => {
  const s = { id: 'cs_1', mode: 'payment', payment_status: 'paid', metadata: { userId: 'u1', planId: 'pack30', kind: 'pack' } };
  expect(inboxEntryFor(s)).toEqual({ key: 'pack30_cs_1', uid: 'u1', kind: 'credits', amount: 30, sessionId: 'cs_1', planId: 'pack30' });
  expect(inboxEntryFor({ ...s, metadata: { userId: 'u1', planId: 'firmas5' } })).toMatchObject({ kind: 'signatures', amount: 5, key: 'firmas5_cs_1' });
  expect(inboxEntryFor({ ...s, payment_status: 'unpaid' })).toBeNull();
  expect(inboxEntryFor({ ...s, metadata: { planId: 'pack30' } })).toBeNull();           // no user
  expect(inboxEntryFor({ ...s, client_reference_id: 'u2', metadata: { planId: 'pack30' } })?.uid).toBe('u2');
  expect(inboxEntryFor({ ...s, metadata: { userId: 'u1', planId: 'estudiantes' } })).toBeNull(); // legacy document sale
  expect(isPackSession({ ...s, payment_status: 'unpaid' })).toBe(true);
});

test('subscription fields: plan, tier, country, interval and the anchor monthly periods run from', () => {
  expect(subscriptionFields({
    metadata: { planId: 'empresa-negocio', planTier: 'EmpresaNegocio', country: 'ES', interval: 'annual' },
    billing_cycle_anchor: 1_790_000_000, current_period_end: 1_821_536_000,
  })).toEqual({ item: 'empresa-negocio', planTier: 'EmpresaNegocio', country: 'ES', interval: 'annual', anchor: 1_790_000_000_000, currentPeriodEnd: 1_821_536_000_000 });
  // Legacy subscription: no planId → nothing for the v4 engine.
  expect(subscriptionFields({ metadata: { planType: 'Autoservicio' }, start_date: 10 })).toMatchObject({ item: null, interval: null, anchor: 10_000 });
  expect(isV4Subscription({ planId: 'abogado' })).toBe(true);
  expect(isV4Subscription({ planType: 'Autoservicio' })).toBe(false);
});
