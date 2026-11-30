import { expect, test } from '@playwright/test';
import { planMigration, summarize } from '@/lib/credits/migration';
import { packExpiry } from '@/lib/credits/core';
import { buildReport } from '@/lib/credits/report';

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


test('admin report: usage by action and plan; refunds and grants are not usage', () => {
  const r = buildReport([
    { action: 'consulta', plan: 'Abogados', cost: 1, status: 'shadow', actorUid: 'a' },
    { action: 'consulta', plan: 'Abogados', cost: 1, status: 'shadow', actorUid: 'b', wouldBlock: true },
    { action: 'documento', plan: 'Abogados', cost: 3, status: 'refunded', actorUid: 'a' },
    { action: 'documento', plan: 'Autoservicio', cost: 3, status: 'charged', actorUid: 'c' },
    { action: 'grant_welcome', delta: 20, status: 'grant' },
    { action: 'documento', delta: 3, status: 'refund' },
  ]);
  expect(r.lines).toEqual([
    { action: 'documento', plan: 'Autoservicio', count: 1, credits: 3, refunded: 0, wouldBlock: 0, users: 1 },
    { action: 'consulta', plan: 'Abogados', count: 2, credits: 2, refunded: 0, wouldBlock: 1, users: 2 },
    { action: 'documento', plan: 'Abogados', count: 1, credits: 0, refunded: 1, wouldBlock: 0, users: 1 },
  ]);
  expect(r.totals).toEqual({ count: 4, credits: 5, refunded: 1, wouldBlock: 1, users: 3 });
});
