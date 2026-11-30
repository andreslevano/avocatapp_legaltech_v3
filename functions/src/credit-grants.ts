// Precios v4 / Empresa phase 2 — what the Stripe webhook records for credits. Pure (no Firebase) so it is
// unit-tested from the app repo (tests/unit/credit-grants.node.spec.ts), which checks it against the
// catalogue in src/lib/pricing.ts (functions can't import from src/).
//
// The webhook does NOT compute grants: it records state, and the app's credit engine
// (src/lib/credits/server.ts syncAccount, called via POST /api/cron/credits) grants from it:
//   · subscriptions → users.billing gets item / planTier / country / interval / anchor (subscriptionFields)
//     and the plan credits are granted per anniversary period while the subscription is paid;
//   · one-time packs → a durable inbox row credit_grants_inbox/{key} (inboxEntryFor).
// Legacy paths stay in index.ts: Autoservicio subscriptions without a planId (100 credits per cycle on
// users.creditos_disponibles) and the €10 "credito_topup".

/** One-time products: Pack 30 créditos (D1) and Pack 5 envíos a firma (D3). */
export const PACKS: Record<string, { kind: 'credits' | 'signatures'; amount: number }> = {
  pack30: { kind: 'credits', amount: 30 },
  firmas5: { kind: 'signatures', amount: 5 },
};

export interface InboxEntry { key: string; uid: string; kind: 'credits' | 'signatures'; amount: number; sessionId: string; planId: string }

type SessionLike = { id: string; mode?: string | null; payment_status?: string | null; client_reference_id?: string | null; metadata?: Record<string, string> | null };

/** A paid pack checkout → its inbox row (key = session id: a retried webhook never grants twice). */
export function inboxEntryFor(s: SessionLike): InboxEntry | null {
  const planId = s.metadata?.planId ?? '';
  const pack = PACKS[planId];
  if (!pack || s.mode !== 'payment' || s.payment_status !== 'paid') return null;
  const uid = s.metadata?.userId || s.client_reference_id || '';
  if (!uid) return null;
  return { key: `${planId}_${s.id}`, uid, kind: pack.kind, amount: pack.amount, sessionId: s.id, planId };
}

/** True for a pack checkout (paid or not) — the purchases handler must not treat it as a document sale. */
export const isPackSession = (s: SessionLike) => s.mode === 'payment' && !!PACKS[s.metadata?.planId ?? ''];

/** v4 subscriptions carry metadata.planId (src/lib/checkout.ts); legacy ones don't. */
export const isV4Subscription = (meta: Record<string, string> | null | undefined) => !!meta?.planId;

type SubscriptionLike = {
  metadata?: Record<string, string> | null;
  billing_cycle_anchor?: number | null;
  start_date?: number | null;
  current_period_end?: number | null;
};

/**
 * What users.billing keeps from a subscription so the app can grant credits: the plan (item), Empresa tier,
 * country, interval and the anchor (ms) monthly periods run from — for annual plans too (D2).
 */
export function subscriptionFields(sub: SubscriptionLike): Record<string, string | number | null> {
  const m = sub.metadata ?? {};
  const anchorS = sub.billing_cycle_anchor ?? sub.start_date ?? null;
  return {
    item: m.planId || null,
    planTier: m.planTier || null,
    country: m.country || null,
    interval: m.interval === 'annual' ? 'annual' : m.planId ? 'monthly' : null,
    anchor: typeof anchorS === 'number' ? anchorS * 1000 : null,
    currentPeriodEnd: typeof sub.current_period_end === 'number' ? sub.current_period_end * 1000 : null,
  };
}
