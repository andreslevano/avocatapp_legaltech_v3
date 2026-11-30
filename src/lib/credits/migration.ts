// Legacy balance → credit buckets (phase 1 migration; scripts/credits/migrate-legacy-balances.ts).
// Pure, unit tested. Run it right before switching CREDITS_MODE=enforce: until then the legacy
// users.creditos_disponibles is the balance Particular really spends (and it diverges from the shadow
// buckets), so the migration SETS the non-plan buckets to the legacy balance instead of adding to them.
//
// Rule: the welcome part (≤ 20, if the welcome flag is set) → bucket `welcome`; the rest → bucket
// `migrated` (source 'grant'). Both expire 12 months after the migration (D1) unless the existing
// welcome bucket expires earlier. Plan credits are not touched (they come from the plan allowance).

import { WELCOME_CREDITS } from '@/lib/pricing';
import { packExpiry, type Bucket } from './core';

export interface LegacyUser {
  uid: string;
  plan?: string | null;
  creditos_disponibles?: unknown;
  welcomeCreditsGranted?: unknown;
  stripe_customer_id?: unknown;
  billing?: { item?: string | null } | null;
}

export interface MigrationPlan {
  uid: string;
  plan: string;
  legacy: number;
  buckets: Bucket[];
  /** Legacy Autoservicio subscription (100 credits per cycle via the old webhook) — phase 2 maps it. */
  legacySubscriber: boolean;
}

export function planMigration(u: LegacyUser, existing: Bucket[], now: number): MigrationPlan | null {
  const legacy = typeof u.creditos_disponibles === 'number' && Number.isFinite(u.creditos_disponibles) ? Math.max(0, Math.floor(u.creditos_disponibles)) : 0;
  const legacySubscriber = u.plan === 'Autoservicio' && !!u.stripe_customer_id && !u.billing?.item;
  if (legacy === 0 && !existing.some(b => (b.source === 'welcome' || b.id === 'migrated') && b.remaining > 0)) {
    return legacySubscriber ? { uid: u.uid, plan: u.plan ?? '—', legacy, buckets: [], legacySubscriber } : null;
  }
  const welcome = u.welcomeCreditsGranted === true ? Math.min(WELCOME_CREDITS, legacy) : 0;
  const rest = legacy - welcome;
  const prevWelcome = existing.find(b => b.id === 'welcome');
  const exp = packExpiry(now);
  const buckets: Bucket[] = [
    { id: 'welcome', source: 'welcome', amount: Math.max(welcome, prevWelcome?.amount ?? 0), remaining: welcome, grantedAt: prevWelcome?.grantedAt ?? now, expiresAt: Math.min(prevWelcome?.expiresAt ?? exp, exp), grantKey: 'welcome' },
    { id: 'migrated', source: 'grant', amount: rest, remaining: rest, grantedAt: now, expiresAt: exp, grantKey: 'migrated' },
  ];
  return { uid: u.uid, plan: u.plan ?? '—', legacy, buckets, legacySubscriber };
}

export interface MigrationSummary {
  users: number;
  credits: number;
  byPlan: Record<string, { users: number; credits: number }>;
  legacySubscribers: number;
}

export function summarize(plans: MigrationPlan[]): MigrationSummary {
  const byPlan: MigrationSummary['byPlan'] = {};
  for (const p of plans) {
    const k = byPlan[p.plan] ??= { users: 0, credits: 0 };
    k.users++; k.credits += p.legacy;
  }
  return { users: plans.length, credits: plans.reduce((n, p) => n + p.legacy, 0), byPlan, legacySubscribers: plans.filter(p => p.legacySubscriber).length };
}
