// Credit engine — pure core (Empresa epic, phase 1; docs/empresa/PLAN.md §4). No Firebase here: the
// server (./server.ts) reads the state, asks these functions what to do, and writes the result in one
// transaction. Unit tested in tests/unit/credits-core.node.spec.ts.
//
// Model: a subject (a user now, an organisation from phase 3) owns buckets of credits. A charge spends
// buckets in the D1 order, is recorded once per idempotency key in an append-only ledger, and can be
// refunded. Modes: off (engine idle) · shadow (state and ledger are written, never blocks) · enforce.

import { CREDIT_RULES, FAIR_USE, isCountryCode, monthlySendsFor, planById, SIGNATURE, type CountryCode, type PricingPlanId } from '@/lib/pricing';

export type BucketSource = 'plan' | 'rollover' | 'welcome' | 'grant' | 'pack';
/** D1 spend order: current plan month → rolled over → welcome (and manual grants) → packs. */
export const SPEND_ORDER: BucketSource[] = ['plan', 'rollover', 'welcome', 'grant', 'pack'];

export interface Bucket {
  id: string;
  source: BucketSource;
  amount: number;
  remaining: number;
  /** ms epoch */
  grantedAt: number;
  /** ms epoch; null = no expiry */
  expiresAt: number | null;
  /** Stripe event / invoice / period id that created it (idempotent grants). */
  grantKey?: string | null;
}

export type Subject = { kind: 'user'; uid: string } | { kind: 'org'; orgId: string; memberUid: string };
export const subjectIdOf = (s: Subject) => (s.kind === 'user' ? `u_${s.uid}` : `o_${s.orgId}`);

export interface Account {
  subjectId: string;
  /** Plan allowance per period; null = no plan credits (packs / welcome only, or by contract). */
  monthly: number | null;
  fairUse: boolean;
  planId: PricingPlanId | null;
  /** Period anchor (subscription billing anchor, phase 2); null = calendar months. */
  anchor?: number | null;
  /** Current period (ms epoch, end exclusive). null = never started. */
  periodStart: number | null;
  periodEnd: number | null;
  usedThisPeriod: number;
  overageThisPeriod: number;
}

export type CreditsMode = 'off' | 'shadow' | 'enforce';
export function parseMode(v: string | undefined | null): CreditsMode {
  const m = (v ?? '').trim().toLowerCase();
  return m === 'off' || m === 'enforce' ? m : 'shadow';
}

const DAY = 86_400_000;

// ── Buckets ──────────────────────────────────────────────────────────────────

export const isLive = (b: Bucket, now: number) => b.remaining > 0 && (b.expiresAt === null || b.expiresAt > now);

/** Live buckets in spend order (D1), oldest first within each source. */
export function spendOrder(buckets: Bucket[], now: number): Bucket[] {
  const rank = (s: BucketSource) => SPEND_ORDER.indexOf(s);
  return buckets
    .filter(b => isLive(b, now))
    .sort((a, b) => rank(a.source) - rank(b.source) || a.grantedAt - b.grantedAt || (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
}

export const balanceOf = (buckets: Bucket[], now: number) =>
  buckets.filter(b => isLive(b, now)).reduce((n, b) => n + b.remaining, 0);

// ── Periods ──────────────────────────────────────────────────────────────────

/** Adds months in UTC, clamping the day (31 Jan + 1 month → 28/29 Feb). */
export function addMonths(ts: number, n: number): number {
  const d = new Date(ts);
  const day = d.getUTCDate();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.getTime();
}

/**
 * The period that contains `now`. With an anchor (subscription start, phase 2) periods run from the
 * anchor's day each month; without one (phase 1) they are calendar months in UTC.
 */
export function periodAt(now: number, anchor: number | null = null): { start: number; end: number } {
  if (anchor === null) {
    const d = new Date(now);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    return { start, end: addMonths(start, 1) };
  }
  let start = anchor;
  if (now < anchor) return { start: anchor, end: addMonths(anchor, 1) };
  // Jump close, then step (months between anchor and now).
  const a = new Date(anchor), n = new Date(now);
  let k = Math.max(0, (n.getUTCFullYear() - a.getUTCFullYear()) * 12 + n.getUTCMonth() - a.getUTCMonth() - 1);
  start = addMonths(anchor, k);
  while (addMonths(anchor, k + 1) <= now) { k++; start = addMonths(anchor, k); }
  return { start, end: addMonths(anchor, k + 1) };
}

const isoDay = (ts: number) => new Date(ts).toISOString().slice(0, 10);

export interface RollResult {
  account: Account;
  /** New buckets to create (deterministic ids → safe under transaction retries). */
  created: Bucket[];
  /** Buckets ended by the roll (old plan month moved into rollover). */
  closed: string[];
  rolled: boolean;
}

/**
 * Starts the period containing `now` when the account's one has ended (D1):
 * - the new plan bucket = `monthly` (when `grantPlan`: lazy grants in phase 1; phase 2 grants come
 *   from billing instead),
 * - what's left of the previous plan month rolls over ONE month, capped so plan + rollover never
 *   exceed rolloverCapMultiplier × monthly; older rollover simply expires,
 * - nothing rolls over across a gap (inactive months), and usage counters reset.
 */
export function rollPeriod(account: Account, buckets: Bucket[], now: number, opts: { grantPlan: boolean; anchor?: number | null } = { grantPlan: true }): RollResult {
  const anchor = opts.anchor === undefined ? account.anchor ?? null : opts.anchor;
  // A new anchor (the user subscribed, or the subscription restarted): the period restarts there. The
  // previous plan month closes without rollover and the plan grant starts fresh (phase 2, D2).
  const reanchor = account.periodEnd !== null && (account.anchor ?? null) !== anchor;
  if (!reanchor && account.periodEnd !== null && now < account.periodEnd) return { account, created: [], closed: [], rolled: false };
  const p = periodAt(now, anchor);
  const monthly = account.monthly ?? 0;
  const created: Bucket[] = [];
  const closed: string[] = [];

  const contiguous = !reanchor && account.periodEnd !== null && account.periodEnd === p.start;
  const prevPlan = buckets.filter(b => b.source === 'plan' && b.remaining > 0 && account.periodEnd !== null && (reanchor ? isLive(b, now) : b.expiresAt === account.periodEnd));
  const left = prevPlan.reduce((n, b) => n + b.remaining, 0);
  prevPlan.forEach(b => closed.push(b.id));
  const cap = Math.max(0, monthly * (CREDIT_RULES.rolloverCapMultiplier - 1));
  const roll = contiguous && monthly > 0 ? Math.min(left, cap) : 0;
  if (roll > 0) {
    created.push({ id: `rollover_${isoDay(p.start)}`, source: 'rollover', amount: roll, remaining: roll, grantedAt: p.start, expiresAt: p.end, grantKey: `rollover_${isoDay(p.start)}` });
  }
  if (opts.grantPlan && monthly > 0) {
    created.push({ id: `plan_${isoDay(p.start)}`, source: 'plan', amount: monthly, remaining: monthly, grantedAt: p.start, expiresAt: p.end, grantKey: `plan_${isoDay(p.start)}` });
  }
  return {
    account: { ...account, anchor, periodStart: p.start, periodEnd: p.end, usedThisPeriod: 0, overageThisPeriod: 0 },
    created, closed, rolled: true,
  };
}

/** Applies a roll to an in-memory bucket list (for views and for planning the charge). */
export function withRoll(buckets: Bucket[], roll: RollResult): Bucket[] {
  const closed = new Set(roll.closed);
  const ids = new Set(roll.created.map(b => b.id));
  return [...buckets.filter(b => !ids.has(b.id)).map(b => (closed.has(b.id) ? { ...b, remaining: 0 } : b)), ...roll.created];
}

// ── Charging ─────────────────────────────────────────────────────────────────

export interface Part { bucketId: string; source: BucketSource; amount: number }

export interface ConsumeInput {
  account: Account;
  buckets: Bucket[];
  cost: number;
  now: number;
  mode: CreditsMode;
  /** Pilot users and admins: charged in the ledger, never blocked. */
  exempt?: boolean;
  /** Never block (e.g. the best-effort top-up after an agent answer): spend what there is. */
  allowPartial?: boolean;
}

export type ConsumeDecision =
  | {
      ok: true;
      breakdown: Part[];
      /** Fair-use credits used beyond the buckets (D7). */
      overage: number;
      /** Credits not covered at all (shadow / exempt / partial only). */
      uncovered: number;
      /** Enforce would have refused this charge. */
      wouldBlock: boolean;
      /** ≥ 80 % of the fair-use allowance used (D7). */
      warn: boolean;
      balanceAfter: number;
      usedAfter: number;
    }
  | { ok: false; reason: 'insufficient'; balance: number; cost: number; overageLeft: number };

export function overageLeft(account: Account): number {
  if (!account.fairUse || !account.monthly) return 0;
  return Math.max(0, Math.floor(account.monthly * FAIR_USE.overage) - account.overageThisPeriod);
}

export function fairUseWarn(account: Account, used: number): boolean {
  return !!account.fairUse && !!account.monthly && used >= FAIR_USE.warnAt * account.monthly;
}

/**
 * Plans one charge. D1 order; then (fair-use plans only) up to 20 % overage once every bucket is
 * empty (C3); then insufficient → blocked in enforce mode unless exempt / partial.
 */
export function planConsume(input: ConsumeInput): ConsumeDecision {
  const { account, buckets, cost, now } = input;
  const ordered = spendOrder(buckets, now);
  const balance = ordered.reduce((n, b) => n + b.remaining, 0);
  const breakdown: Part[] = [];
  let need = Math.max(0, cost);
  for (const b of ordered) {
    if (need <= 0) break;
    const take = Math.min(b.remaining, need);
    if (take > 0) { breakdown.push({ bucketId: b.id, source: b.source, amount: take }); need -= take; }
  }
  const room = overageLeft(account);
  const overage = Math.min(need, room);
  const uncovered = need - overage;
  const wouldBlock = uncovered > 0;
  if (wouldBlock && input.mode === 'enforce' && !input.exempt && !input.allowPartial) {
    return { ok: false, reason: 'insufficient', balance, cost, overageLeft: room };
  }
  const spent = breakdown.reduce((n, p) => n + p.amount, 0);
  const usedAfter = account.usedThisPeriod + spent + overage;
  return {
    ok: true, breakdown, overage, uncovered, wouldBlock,
    warn: fairUseWarn(account, usedAfter),
    balanceAfter: balance - spent,
    usedAfter,
  };
}

/** New `remaining` per bucket after a breakdown (or a refund, with sign = +1). */
export function applyParts(buckets: Bucket[], parts: Part[], sign: -1 | 1 = -1): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of parts) {
    const b = buckets.find(x => x.id === p.bucketId);
    if (!b) continue;
    const cur = out.get(b.id) ?? b.remaining;
    out.set(b.id, Math.max(0, Math.min(b.amount, cur + sign * p.amount)));
  }
  return out;
}

// ── Idempotency and refunds ──────────────────────────────────────────────────

export type LedgerStatus = 'charged' | 'shadow' | 'refunded';
export interface LedgerLike { status: LedgerStatus }

/** Same key twice never charges twice; a refunded charge may be charged again (a retried action). */
export function idempotencyOutcome(existing: LedgerLike | null): 'new' | 'duplicate' | 'recharge' {
  if (!existing) return 'new';
  return existing.status === 'refunded' ? 'recharge' : 'duplicate';
}

export interface RefundPlan {
  /** bucketId → new remaining (live buckets). */
  updates: Map<string, number>;
  /** Credits whose bucket has expired come back as a short grant (D1 refundGraceDays). */
  created: Bucket[];
  restored: number;
}

export function planRefund(parts: Part[], buckets: Bucket[], now: number, ledgerId: string): RefundPlan {
  const live = buckets.filter(b => b.expiresAt === null || b.expiresAt > now);
  const back: Part[] = [];
  let expired = 0;
  for (const p of parts) {
    if (live.some(b => b.id === p.bucketId)) back.push(p);
    else expired += p.amount;
  }
  const updates = applyParts(live, back, 1);
  const created: Bucket[] = expired > 0
    ? [{ id: `refund_${ledgerId}`, source: 'grant', amount: expired, remaining: expired, grantedAt: now, expiresAt: now + CREDIT_RULES.refundGraceDays * DAY, grantKey: `refund_${ledgerId}` }]
    : [];
  return { updates, created, restored: parts.reduce((n, p) => n + p.amount, 0) };
}

// ── Allowance per plan (phase 2: from billing) ───────────────────────────────

export interface AllowanceInput {
  plan?: string | null;
  planTier?: string | null;
  /** users.billing (src/lib/billing/access.ts + functions/src/billing-status.ts). */
  billing?: { item?: string | null; status?: string | null; country?: string | null; anchor?: unknown } | null;
  /** accessForUserDoc(...).allowed */
  accessAllowed: boolean;
}

/** Statuses that keep the plan allowance (display, fair use). New monthly grants need GRANTING. */
const PAID = ['active', 'trialing', 'past_due', 'unpaid'];
const GRANTING = ['active', 'trialing'];
const TIER_PLAN: Record<string, PricingPlanId> = { EmpresaInicial: 'empresa-inicial', EmpresaNegocio: 'empresa-negocio', EmpresaMedida: 'empresa-medida' };
/** Legacy Autoservicio subscription (50 €/mes, 100 credits per cycle — src/lib/plans.ts PARTICULARES_LEGACY_BUNDLE). */
export const LEGACY_AUTOSERVICIO_MONTHLY = 100;
const PLAN_IDS: PricingPlanId[] = ['estudiante', 'particular', 'abogado', 'empresa-inicial', 'empresa-negocio', 'empresa-medida'];

/**
 * Monthly plan credits for a personal account.
 * - A v4 subscription (`billing.item`) decides the plan (estudiante / particular / abogado / empresa-*).
 * - Abogados without a v4 subscription (legacy, grandfathered) keep the Abogado / tier allowance.
 * - The legacy Autoservicio subscription keeps its 100 credits per cycle.
 */
export function allowanceFor(u: AllowanceInput): { monthly: number | null; fairUse: boolean; planId: PricingPlanId | null } {
  const none = { monthly: null, fairUse: false, planId: null };
  if (!u.accessAllowed) return none;
  const status = String(u.billing?.status ?? '');
  const item = u.billing?.item;
  let id: PricingPlanId | null = null;
  if (item && (PLAN_IDS as string[]).includes(item)) {
    if (!PAID.includes(status)) return none;
    id = item as PricingPlanId;
  } else if (u.plan === 'Abogados') {
    id = (u.planTier && TIER_PLAN[u.planTier]) || 'abogado';
  } else if (u.plan === 'Autoservicio' && PAID.includes(status)) {
    return { monthly: LEGACY_AUTOSERVICIO_MONTHLY, fairUse: false, planId: null };
  }
  if (!id) return none;
  const plan = planById(id);
  return { monthly: plan.creditsPerMonth, fairUse: plan.fairUse, planId: id };
}

const ms = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const o = v as { toMillis?: () => number } | null;
  return o && typeof o.toMillis === 'function' ? o.toMillis() : null;
};

export interface CreditContext {
  allowance: ReturnType<typeof allowanceFor>;
  /** Billing anchor for v4 subscriptions; null = calendar months (legacy accounts). */
  anchor: number | null;
  /** Whether a new period gets the plan grant (paid subscription, or a grandfathered legacy account). */
  grantPlan: boolean;
  country: CountryCode;
  /** Firma Avocat sends per period (D3); null = none / by contract. */
  sendsAllowance: number | null;
}

export function contextFor(u: AllowanceInput): CreditContext {
  const allowance = allowanceFor(u);
  const status = String(u.billing?.status ?? '');
  const v4 = !!u.billing?.item && (PLAN_IDS as string[]).includes(String(u.billing.item));
  const legacyAuto = !v4 && u.plan === 'Autoservicio';
  const grantPlan = !!allowance.monthly && (v4 || legacyAuto ? GRANTING.includes(status) : true);
  const raw = String(u.billing?.country ?? '').toUpperCase();
  const country: CountryCode = isCountryCode(raw) ? raw as CountryCode : 'ES';
  return {
    allowance,
    anchor: v4 || legacyAuto ? ms(u.billing?.anchor) : null,
    grantPlan,
    country,
    sendsAllowance: allowance.planId ? monthlySendsFor(allowance.planId, country) : null,
  };
}

// ── Signatures (D3): monthly allowance, then signature packs ─────────────────

export interface SignaturePack { id: string; amount: number; remaining: number; grantedAt: number; expiresAt: number | null }

export type SignatureDecision =
  | { ok: true; source: 'allowance' | 'pack' | 'none'; packId?: string; usedAfter: number; wouldBlock: boolean }
  | { ok: false; reason: 'signature_quota'; allowance: number; used: number };

/** One Firma Avocat send: the period's allowance first, then the oldest live signature pack. */
export function planSignatureUse(input: { allowance: number | null; used: number; packs: SignaturePack[]; now: number; mode: CreditsMode; exempt?: boolean }): SignatureDecision {
  const allowance = input.allowance ?? 0;
  if (input.used < allowance) return { ok: true, source: 'allowance', usedAfter: input.used + 1, wouldBlock: false };
  const pack = input.packs
    .filter(p => p.remaining > 0 && (p.expiresAt === null || p.expiresAt > input.now))
    .sort((a, b) => a.grantedAt - b.grantedAt)[0];
  if (pack) return { ok: true, source: 'pack', packId: pack.id, usedAfter: input.used, wouldBlock: false };
  if (input.mode === 'enforce' && !input.exempt) return { ok: false, reason: 'signature_quota', allowance, used: input.used };
  return { ok: true, source: 'none', usedAfter: input.used + 1, wouldBlock: true };
}

export const signaturePackExpiry = (ts: number) => addMonths(ts, SIGNATURE.pack.validityMonths);

// ── View ─────────────────────────────────────────────────────────────────────

export interface CreditsView {
  balance: number;
  monthly: number | null;
  used: number;
  periodEnd: number | null;
  warn: boolean;
  overageLeft: number;
  bySource: Record<BucketSource, number>;
  /** The soonest expiry of non-plan credits (packs / welcome / grants). */
  nextExpiry: { amount: number; at: number } | null;
}

export function viewOf(account: Account, buckets: Bucket[], now: number, opts: { grantPlan: boolean; anchor?: number | null } = { grantPlan: true }): CreditsView {
  const roll = rollPeriod(account, buckets, now, opts);
  const acc = roll.account;
  const live = withRoll(buckets, roll).filter(b => isLive(b, now));
  const bySource = { plan: 0, rollover: 0, welcome: 0, grant: 0, pack: 0 } as Record<BucketSource, number>;
  for (const b of live) bySource[b.source] += b.remaining;
  const exp = live.filter(b => b.source !== 'plan' && b.source !== 'rollover' && b.expiresAt !== null).sort((a, b) => a.expiresAt! - b.expiresAt!)[0];
  return {
    balance: live.reduce((n, b) => n + b.remaining, 0),
    monthly: acc.monthly,
    used: acc.usedThisPeriod,
    periodEnd: acc.periodEnd,
    warn: fairUseWarn(acc, acc.usedThisPeriod),
    overageLeft: overageLeft(acc),
    bySource,
    nextExpiry: exp ? { amount: exp.remaining, at: exp.expiresAt! } : null,
  };
}

/** Expiry for a pack / welcome bucket granted at `ts` (D1: 12 months). */
export const packExpiry = (ts: number) => addMonths(ts, CREDIT_RULES.packValidityMonths);
export const welcomeExpiry = (ts: number) => addMonths(ts, CREDIT_RULES.welcomeValidityMonths);

/** Browser-callable actions (POST /api/credits/consume): the rest are charged by their server route. */
export const BROWSER_ACTIONS = ['documento', 'consulta-documento'] as const;
