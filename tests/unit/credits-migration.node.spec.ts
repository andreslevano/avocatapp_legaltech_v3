import { expect, test } from '@playwright/test';
import { planMigration, summarize } from '@/lib/credits/migration';
import { packExpiry } from '@/lib/credits/core';

const NOW = Date.UTC(2026, 11, 1);

test('legacy balance → welcome (≤ 20) + migrated grant, both 12 months', () => {
  const p = planMigration({ uid: 'a', plan: 'Autoservicio', creditos_disponibles: 57, welcomeCreditsGranted: true }, [], NOW)!;
  expect(p.legacy).toBe(57);
  expect(p.buckets).toEqual([
    expect.objectContaining({ id: 'welcome', source: 'welcome', remaining: 20, expiresAt: packExpiry(NOW) }),
    expect.objectContaining({ id: 'migrated', source: 'grant', remaining: 37, expiresAt: packExpiry(NOW) }),
  ]);
});

test('sets (not adds): a shadow welcome bucket is replaced by the real legacy balance, keeping its earlier expiry', () => {
  const early = NOW + 86_400_000 * 100;
  const p = planMigration({ uid: 'b', plan: 'Abogados', creditos_disponibles: 12, welcomeCreditsGranted: true },
    [{ id: 'welcome', source: 'welcome', amount: 20, remaining: 20, grantedAt: NOW - 1000, expiresAt: early }], NOW)!;
  expect(p.buckets[0]).toMatchObject({ id: 'welcome', remaining: 12, amount: 20, expiresAt: early });
  expect(p.buckets[1]).toMatchObject({ id: 'migrated', remaining: 0 });
});

test('nothing to migrate → null; bad values are 0; legacy subscribers are reported', () => {
  expect(planMigration({ uid: 'c', plan: 'Abogados' }, [], NOW)).toBeNull();
  expect(planMigration({ uid: 'd', plan: 'Abogados', creditos_disponibles: 'x' }, [], NOW)).toBeNull();
  const sub = planMigration({ uid: 'e', plan: 'Autoservicio', creditos_disponibles: 0, stripe_customer_id: 'cus_1' }, [], NOW)!;
  expect(sub).toMatchObject({ legacySubscriber: true, buckets: [] });
  const s = summarize([sub, planMigration({ uid: 'f', plan: 'Autoservicio', creditos_disponibles: 5 }, [], NOW)!]);
  expect(s).toEqual({ users: 2, credits: 5, legacySubscribers: 1, byPlan: { Autoservicio: { users: 2, credits: 5 } } });
});
