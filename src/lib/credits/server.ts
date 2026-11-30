// Credit engine — server (Admin SDK). The decisions are in ./core.ts (pure); this file reads the state,
// applies them in ONE Firestore transaction and writes the ledger. docs/empresa/PLAN.md §4.
//
// Collections (server-only writes; rules: owner can read):
//   credit_accounts/{subjectId}                 account + balance cache
//   credit_accounts/{subjectId}/buckets/{id}    credit buckets
//   credit_ledger/{ledgerId}                    append-only; ledgerId = hash(subjectId + idempotency key)
//
// CREDITS_MODE = off | shadow (default) | enforce. Shadow writes everything and never blocks; the legacy
// Particular charge (users.creditos_disponibles, 1 credit per tool action) keeps applying until enforce.

import { createHash, randomUUID } from 'crypto';
import { FieldValue, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase-admin';
import { actionCost, type CreditActionId } from '@/lib/pricing';
import { accessForUserDoc } from '@/lib/billing/access';
import { isPilotUser } from '@/lib/pilot-users';
import { memberLimitCheck, orgAccessFor } from '@/lib/orgs/core';
import {
  applyParts, contextFor, idempotencyOutcome, packExpiry, parseMode, planConsume, planRefund, planSignatureUse, rollPeriod,
  signaturePackExpiry, subjectIdOf, viewOf, withRoll,
  type Account, type Bucket, type CreditContext, type CreditsMode, type CreditsView, type LedgerStatus, type Part, type SignaturePack, type Subject,
} from './core';

export const creditsMode = (): CreditsMode => parseMode(process.env.CREDITS_MODE);
/** Balance, costs on buttons and warnings are shown when enforcing, or for a review (CREDITS_UI=on). */
export const creditsUiVisible = () => creditsMode() === 'enforce' || process.env.CREDITS_UI === 'on';

export class InsufficientCreditsError extends Error {
  readonly code = 'insufficient_credits';
  readonly status = 402;
  constructor(readonly balance: number, readonly cost: number) {
    super('No te quedan créditos suficientes para esta acción.');
  }
}

/** Empresa pool: the admin's monthly limit for this member is used up (enforce mode only). */
export class MemberLimitError extends Error {
  readonly code = 'member_limit';
  readonly status = 402;
  constructor(readonly limit: number, readonly remaining: number, readonly cost: number) {
    super('Has llegado al límite mensual de créditos que te ha asignado tu empresa. Pide a un administrador que lo amplíe.');
  }
}

export interface Actor { uid: string; email?: string | null }
export interface ChargeMeta {
  route: string;
  tool?: string;
  docId?: string | null;
  caseId?: string | null;
  [k: string]: unknown;
}
export interface ChargeResult {
  ledgerId: string | null;
  charged: number;
  mode: CreditsMode;
  duplicate: boolean;
  enforced: boolean;
  wouldBlock: boolean;
  warn: boolean;
  balance: number | null;
}

const accounts = () => db().collection('credit_accounts');
const ledger = () => db().collection('credit_ledger');
export const ledgerIdFor = (subjectId: string, key: string) => createHash('sha256').update(`${subjectId}:${key}`).digest('hex').slice(0, 40);

/** `Idempotency-Key` header (8–80 safe chars) or a fresh one (no idempotency across requests). */
export function idempotencyKeyFrom(req: Request): string {
  const k = req.headers.get('Idempotency-Key')?.trim() ?? '';
  return /^[A-Za-z0-9_.:-]{8,80}$/.test(k) ? k : `srv_${randomUUID()}`;
}

function toMs(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const o = v as { toMillis?: () => number };
  return typeof o.toMillis === 'function' ? o.toMillis() : null;
}

function bucketFrom(id: string, d: FirebaseFirestore.DocumentData): Bucket {
  return {
    id, source: d.source, amount: Number(d.amount) || 0, remaining: Number(d.remaining) || 0,
    grantedAt: toMs(d.grantedAt) ?? 0, expiresAt: toMs(d.expiresAt), grantKey: d.grantKey ?? null,
  };
}

function accountFrom(subjectId: string, d: FirebaseFirestore.DocumentData | undefined, ctx: CreditContext): Account {
  const fresh = ctx.allowance;
  return {
    subjectId,
    // Plan changes (upgrade, cancel) apply from the next charge.
    monthly: fresh.monthly, fairUse: fresh.fairUse, planId: fresh.planId,
    anchor: toMs(d?.anchor),
    periodStart: toMs(d?.periodStart), periodEnd: toMs(d?.periodEnd),
    usedThisPeriod: Number(d?.usedThisPeriod) || 0,
    overageThisPeriod: Number(d?.overageThisPeriod) || 0,
  };
}

interface Loaded {
  sid: string;
  accountRef: DocumentReference;
  account: Account;
  buckets: Bucket[];
  user: FirebaseFirestore.DocumentData;
  exempt: boolean;
  existed: boolean;
  ctx: CreditContext;
  /** Firma Avocat sends used in the stored period, and the live signature packs (D3). */
  sigUsed: number;
  sigPeriodStart: number | null;
  sigPacks: SignaturePack[];
  /** Empresa pool: this member's monthly limit and usage in the stored period. */
  memberLimit: number | null;
  memberUsed: number;
  memberPeriodStart: number | null;
}

/** Reads everything a charge needs (inside the transaction: all reads before any write). */
type CreditContextBilling = { item?: string; status?: string; country?: string; anchor?: unknown } | null;

type Getter = {
  (ref: DocumentReference): Promise<FirebaseFirestore.DocumentSnapshot>;
  (q: FirebaseFirestore.Query): Promise<FirebaseFirestore.QuerySnapshot>;
};
const txGetter = (tx: Transaction) => ((r: DocumentReference | FirebaseFirestore.Query) => tx.get(r as DocumentReference)) as Getter;
const plainGetter = ((r: DocumentReference | FirebaseFirestore.Query) => (r as DocumentReference).get()) as Getter;

async function loadOrg(get: Getter, subject: Extract<Subject, { kind: 'org' }>): Promise<Loaded> {
  const sid = subjectIdOf(subject);
  const accountRef = accounts().doc(sid);
  const orgRef = db().collection('orgs').doc(subject.orgId);
  const [orgSnap, memberSnap, accSnap, bucketSnap, packSnap] = await Promise.all([
    get(orgRef), get(orgRef.collection('members').doc(subject.memberUid)),
    get(accountRef),
    get(accountRef.collection('buckets').where('remaining', '>', 0)),
    get(accountRef.collection('signature_packs').where('remaining', '>', 0)),
  ]);
  const org = orgSnap.data() ?? {};
  const base = contextFor({
    plan: 'Abogados', planTier: org.planTier as string | undefined,
    billing: (org.billing ?? null) as CreditContextBilling,
    accessAllowed: orgSnap.exists && orgAccessFor({ billing: org.billing ?? null, createdAt: org.createdAt ?? null }).allowed,
  });
  // a Medida: credits and sends by contract (orgs/{id}.monthlyCredits / signatureAllowance).
  const monthly = typeof org.monthlyCredits === 'number' ? org.monthlyCredits : base.allowance.monthly;
  const ctx: CreditContext = {
    ...base,
    allowance: { ...base.allowance, monthly },
    // New monthly grants only while the org's subscription (or manual contract) is active.
    grantPlan: !!monthly && ['active', 'trialing'].includes(String((org.billing as { status?: string } | undefined)?.status ?? '')),
    sendsAllowance: typeof org.signatureAllowance === 'number' ? org.signatureAllowance : base.sendsAllowance,
  };
  const a = accSnap.data();
  const mu = (a?.memberUsage ?? {})[subject.memberUid] as { periodStart?: unknown; used?: unknown } | undefined;
  const limit = memberSnap.get('monthlyCreditLimit');
  return {
    sid, accountRef, user: { plan: 'Abogados', planTier: org.planTier ?? null }, existed: accSnap.exists, ctx,
    account: accountFrom(sid, a, ctx),
    buckets: bucketSnap.docs.map(d => bucketFrom(d.id, d.data())),
    exempt: false,
    sigUsed: Number(a?.signatures?.used) || 0,
    sigPeriodStart: toMs(a?.signatures?.periodStart),
    sigPacks: packSnap.docs.map(d => ({ id: d.id, amount: Number(d.get('amount')) || 0, remaining: Number(d.get('remaining')) || 0, grantedAt: toMs(d.get('grantedAt')) ?? 0, expiresAt: toMs(d.get('expiresAt')) })),
    memberLimit: typeof limit === 'number' ? limit : null,
    memberUsed: Number(mu?.used) || 0,
    memberPeriodStart: toMs(mu?.periodStart),
  };
}

async function load(get: Getter, subject: Subject, actor: Actor): Promise<Loaded> {
  if (subject.kind === 'org') return loadOrg(get, subject);
  const sid = subjectIdOf(subject);
  const accountRef = accounts().doc(sid);
  const [userSnap, accSnap, bucketSnap, packSnap] = await Promise.all([
    get(db().collection('users').doc(subject.uid)),
    get(accountRef),
    get(accountRef.collection('buckets').where('remaining', '>', 0)),
    get(accountRef.collection('signature_packs').where('remaining', '>', 0)),
  ]);
  const user = userSnap.data() ?? {};
  const pilot = isPilotUser(actor.email ?? (user.email as string | undefined) ?? null);
  const ctx = contextFor({
    plan: user.plan as string | undefined, planTier: user.planTier as string | undefined,
    billing: (user.billing ?? null) as CreditContextBilling,
    accessAllowed: accessForUserDoc(user, { pilot }).allowed,
  });
  const a = accSnap.data();
  return {
    sid, accountRef, user, existed: accSnap.exists, ctx,
    account: accountFrom(sid, a, ctx),
    buckets: bucketSnap.docs.map(d => bucketFrom(d.id, d.data())),
    exempt: pilot || user.isAdmin === true,
    sigUsed: Number(a?.signatures?.used) || 0,
    sigPeriodStart: toMs(a?.signatures?.periodStart),
    sigPacks: packSnap.docs.map(d => ({ id: d.id, amount: Number(d.get('amount')) || 0, remaining: Number(d.get('remaining')) || 0, grantedAt: toMs(d.get('grantedAt')) ?? 0, expiresAt: toMs(d.get('expiresAt')) })),
    memberLimit: null, memberUsed: 0, memberPeriodStart: null,
  };
}

function writeBuckets(tx: Transaction, accountRef: DocumentReference, created: Bucket[], updates: Map<string, number>, closed: string[] = []) {
  for (const b of created) {
    tx.set(accountRef.collection('buckets').doc(b.id), {
      source: b.source, amount: b.amount, remaining: updates.get(b.id) ?? b.remaining, grantedAt: b.grantedAt, expiresAt: b.expiresAt,
      grantKey: b.grantKey ?? null, createdAt: FieldValue.serverTimestamp(),
    });
  }
  for (const id of closed) if (!created.some(b => b.id === id)) tx.update(accountRef.collection('buckets').doc(id), { remaining: 0, closedAt: FieldValue.serverTimestamp() });
  for (const [id, remaining] of updates) if (!created.some(b => b.id === id)) tx.update(accountRef.collection('buckets').doc(id), { remaining });
}

/** Sends used in the account's current period (a new period starts at 0). */
const sigUsedIn = (l: Loaded, a: Account) => (l.sigPeriodStart !== null && l.sigPeriodStart === a.periodStart ? l.sigUsed : 0);

function writeAccount(tx: Transaction, l: Loaded, a: Account, balance: number, subject: Subject, sigUsed = sigUsedIn(l, a)) {
  tx.set(l.accountRef, {
    subject, monthly: a.monthly, fairUse: a.fairUse, planId: a.planId, anchor: a.anchor ?? null,
    signatures: { periodStart: a.periodStart, used: sigUsed, allowance: l.ctx.sendsAllowance },
    periodStart: a.periodStart, periodEnd: a.periodEnd,
    usedThisPeriod: a.usedThisPeriod, overageThisPeriod: a.overageThisPeriod,
    balance, updatedAt: FieldValue.serverTimestamp(),
    ...(l.existed ? {} : { createdAt: FieldValue.serverTimestamp() }),
  }, { merge: true });
}

/**
 * Charges `action` once per `idempotencyKey`. Throws InsufficientCreditsError only in enforce mode
 * (never for exempt users or `allowPartial`).
 */
export async function consume(subject: Subject, actor: Actor, action: CreditActionId, idempotencyKey: string, meta: ChargeMeta, opts: { allowPartial?: boolean } = {}): Promise<ChargeResult> {
  const mode = creditsMode();
  const none: ChargeResult = { ledgerId: null, charged: 0, mode, duplicate: false, enforced: false, wouldBlock: false, warn: false, balance: null };
  if (mode === 'off') return none;
  const cost = actionCost(action);
  const sid = subjectIdOf(subject);
  const ledgerId = ledgerIdFor(sid, idempotencyKey);
  const ledgerRef = ledger().doc(ledgerId);

  return db().runTransaction(async tx => {
    const existing = await tx.get(ledgerRef);
    const l = await load(txGetter(tx), subject, actor);
    const outcome = idempotencyOutcome(existing.exists ? { status: existing.get('status') as LedgerStatus } : null);
    if (outcome === 'duplicate') {
      return { ...none, ledgerId, duplicate: true, charged: -Number(existing.get('delta') ?? 0), enforced: existing.get('enforced') === true };
    }
    const now = Date.now();
    const roll = rollPeriod(l.account, l.buckets, now, { grantPlan: l.ctx.grantPlan, anchor: l.ctx.anchor });
    const buckets = withRoll(l.buckets, roll);
    // Empresa pool: the member's monthly limit (set by an admin) comes before the pool itself.
    const memberUsed = subject.kind === 'org' && l.memberPeriodStart !== null && l.memberPeriodStart === roll.account.periodStart ? l.memberUsed : 0;
    const lim = subject.kind === 'org' ? memberLimitCheck(l.memberLimit, memberUsed, cost) : { ok: true, remaining: null };
    if (!lim.ok && mode === 'enforce' && !opts.allowPartial) throw new MemberLimitError(l.memberLimit ?? 0, lim.remaining ?? 0, cost);
    const d = planConsume({ account: roll.account, buckets, cost, now, mode, exempt: l.exempt, allowPartial: opts.allowPartial });
    if (!d.ok) throw new InsufficientCreditsError(d.balance, d.cost);

    const enforced = mode === 'enforce' && !l.exempt;
    const spent = d.breakdown.reduce((n, p) => n + p.amount, 0);
    writeBuckets(tx, l.accountRef, roll.created, applyParts(buckets, d.breakdown), roll.closed);
    const account: Account = { ...roll.account, usedThisPeriod: d.usedAfter, overageThisPeriod: roll.account.overageThisPeriod + d.overage };
    writeAccount(tx, l, account, d.balanceAfter, subject);
    if (subject.kind === 'org') {
      tx.set(l.accountRef, { memberUsage: { [subject.memberUid]: { periodStart: account.periodStart, used: memberUsed + spent + d.overage } } }, { merge: true });
    }
    tx.set(ledgerRef, {
      subjectId: sid, subject, actorUid: actor.uid, space: subject.kind === 'user' ? 'personal' : subject.orgId,
      action, cost, delta: -(spent + d.overage), breakdown: d.breakdown, overage: d.overage, uncovered: d.uncovered,
      wouldBlock: d.wouldBlock || !lim.ok, memberLimitHit: !lim.ok, enforced, mode, status: enforced ? 'charged' : 'shadow',
      plan: (l.user.plan as string | undefined) ?? null, planId: account.planId,
      idempotencyKey, meta, createdAt: FieldValue.serverTimestamp(),
      ...(outcome === 'recharge' ? { rechargedAt: FieldValue.serverTimestamp() } : {}),
    });
    // During the transition the existing UI reads users.creditos_disponibles: mirror it when enforcing.
    if (enforced) tx.set(db().collection('users').doc(subject.kind === 'user' ? subject.uid : actor.uid), { creditos_disponibles: d.balanceAfter, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { ledgerId, charged: spent + d.overage, mode, duplicate: false, enforced, wouldBlock: d.wouldBlock, warn: d.warn, balance: d.balanceAfter };
  });
}

/** Gives a charge back (failed AI call). Idempotent: a refunded entry is not refunded again. */
export async function refund(ledgerId: string, reason: string): Promise<boolean> {
  const ref = ledger().doc(ledgerId);
  return db().runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('status') === 'refunded') return false;
    const sid = snap.get('subjectId') as string;
    const accountRef = accounts().doc(sid);
    const [accSnap, bucketSnap] = await Promise.all([tx.get(accountRef), tx.get(accountRef.collection('buckets'))]);
    const parts = (snap.get('breakdown') ?? []) as Part[];
    const buckets = bucketSnap.docs.map(d => bucketFrom(d.id, d.data()));
    const now = Date.now();
    const plan = planRefund(parts, buckets, now, ledgerId);
    writeBuckets(tx, accountRef, plan.created, plan.updates);
    const overage = Number(snap.get('overage')) || 0;
    const back = plan.restored + overage;
    const createdAt = toMs(snap.get('createdAt'));
    const samePeriod = createdAt !== null && createdAt >= (toMs(accSnap.get('periodStart')) ?? Infinity);
    const subj = snap.get('subject') as Subject | undefined;
    tx.set(accountRef, {
      balance: FieldValue.increment(plan.restored),
      ...(samePeriod ? { usedThisPeriod: FieldValue.increment(-back), overageThisPeriod: FieldValue.increment(-overage) } : {}),
      ...(samePeriod && subj?.kind === 'org' ? { memberUsage: { [String(snap.get('actorUid'))]: { used: FieldValue.increment(-back) } } } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    tx.update(ref, { status: 'refunded', refundedAt: FieldValue.serverTimestamp(), refundReason: reason.slice(0, 200) });
    tx.set(ledger().doc(`refund_${ledgerId}`), {
      subjectId: sid, subject: snap.get('subject'), actorUid: snap.get('actorUid'), space: snap.get('space'),
      action: snap.get('action'), delta: back, breakdown: parts, refundOf: ledgerId, reason: reason.slice(0, 200),
      enforced: snap.get('enforced') === true, mode: snap.get('mode'), status: 'refund', createdAt: FieldValue.serverTimestamp(),
    });
    if (snap.get('enforced') === true && (snap.get('subject') as Subject | undefined)?.kind === 'user') {
      tx.set(db().collection('users').doc((snap.get('subject') as { uid: string }).uid), { creditos_disponibles: FieldValue.increment(plan.restored) }, { merge: true });
    }
    return true;
  });
}

/** Adds a bucket once per `grantKey` (welcome credits, migration, packs from phase 2). */
export async function grant(subject: Subject, b: Omit<Bucket, 'remaining'> & { remaining?: number }, descripcion: string): Promise<boolean> {
  const sid = subjectIdOf(subject);
  const accountRef = accounts().doc(sid);
  const bucketRef = accountRef.collection('buckets').doc(b.id);
  return db().runTransaction(async tx => {
    if ((await tx.get(bucketRef)).exists) return false;
    const remaining = b.remaining ?? b.amount;
    tx.set(bucketRef, { source: b.source, amount: b.amount, remaining, grantedAt: b.grantedAt, expiresAt: b.expiresAt, grantKey: b.grantKey ?? b.id, createdAt: FieldValue.serverTimestamp() });
    tx.set(accountRef, { subject, balance: FieldValue.increment(remaining), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    tx.set(ledger().doc(ledgerIdFor(sid, `grant:${b.id}`)), {
      subjectId: sid, subject, actorUid: subject.kind === 'user' ? subject.uid : subject.memberUid, space: subject.kind === 'user' ? 'personal' : subject.orgId,
      action: `grant_${b.source}`, delta: remaining, breakdown: [{ bucketId: b.id, source: b.source, amount: remaining }],
      enforced: false, mode: creditsMode(), status: 'grant', meta: { descripcion }, createdAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
}

/** What the profile panel shows (the next period is previewed, not written). */
export async function viewFor(uid: string, email?: string | null, subject: Subject = { kind: 'user', uid }): Promise<CreditsView & { signatures: { allowance: number | null; used: number; packs: number }; member?: { limit: number | null; used: number } }> {
  const l = await load(plainGetter, subject, { uid, email });
  const now = Date.now();
  const view = viewOf(l.account, l.buckets, now, { grantPlan: l.ctx.grantPlan, anchor: l.ctx.anchor });
  const nextStart = rollPeriod(l.account, l.buckets, now, { grantPlan: false, anchor: l.ctx.anchor }).account.periodStart;
  return {
    ...view,
    signatures: {
      allowance: l.ctx.sendsAllowance,
      used: l.sigPeriodStart !== null && l.sigPeriodStart === nextStart ? l.sigUsed : 0,
      packs: l.sigPacks.filter(p => p.expiresAt === null || p.expiresAt > now).reduce((n, p) => n + p.remaining, 0),
    },
    ...(subject.kind === 'org' ? { member: { limit: l.memberLimit, used: l.memberPeriodStart !== null && l.memberPeriodStart === nextStart ? l.memberUsed : 0 } } : {}),
  };
}

// ── Legacy Particular charge (until enforce) ─────────────────────────────────

/**
 * Today's rule, unchanged: an Autoservicio account pays 1 credit per tool action from
 * users.creditos_disponibles and is refused at 0. Other plans: no-op. Idempotent per key.
 */
export async function legacyCharge(uid: string, key: string, descripcion: string): Promise<{ ok: boolean; charged: boolean; logId: string }> {
  const userRef = db().collection('users').doc(uid);
  const logId = `legacy_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
  const logRef = userRef.collection('creditos_log').doc(logId);
  return db().runTransaction(async tx => {
    const [u, log] = await Promise.all([tx.get(userRef), tx.get(logRef)]);
    if (u.get('plan') !== 'Autoservicio') return { ok: true, charged: false, logId };
    if (log.exists) return { ok: true, charged: log.get('tipo') === 'consume', logId };
    const current = typeof u.get('creditos_disponibles') === 'number' ? (u.get('creditos_disponibles') as number) : 0;
    if (current <= 0) return { ok: false, charged: false, logId };
    tx.update(userRef, { creditos_disponibles: FieldValue.increment(-1), creditos_consumidos: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    tx.set(logRef, { tipo: 'consume', cantidad: 1, descripcion, createdAt: FieldValue.serverTimestamp() });
    return { ok: true, charged: true, logId };
  });
}

export async function legacyRefund(uid: string, logId: string): Promise<void> {
  const userRef = db().collection('users').doc(uid);
  const logRef = userRef.collection('creditos_log').doc(logId);
  await db().runTransaction(async tx => {
    const log = await tx.get(logRef);
    if (!log.exists || log.get('tipo') !== 'consume') return;
    tx.update(userRef, { creditos_disponibles: FieldValue.increment(1), creditos_consumidos: FieldValue.increment(-1), updatedAt: FieldValue.serverTimestamp() });
    tx.update(logRef, { tipo: 'refunded', refundedAt: FieldValue.serverTimestamp() });
  });
}

// ── Phase 2: grants from billing, packs, signatures ──────────────────────────

/**
 * Durable inbox written by the Stripe webhook (functions/src/credit-grants.ts) for one-time purchases:
 * credit_grants_inbox/{key} = { uid, kind: 'credits' | 'signatures', amount, sessionId, createdAt, processedAt: null }.
 * syncAccount() turns them into buckets / signature packs exactly once.
 */
const inbox = () => db().collection('credit_grants_inbox');

export interface SyncResult { uid: string; rolled: boolean; planGranted: number; packs: number; signaturePacks: number }

/**
 * Brings one personal account up to date (D1, D2, D3): starts the current period from the billing anchor
 * (monthly grant for monthly AND annual subscriptions, only while paid), rolls over / closes the previous
 * month, and applies pending pack purchases. Idempotent: deterministic bucket ids + processed inbox rows.
 * Called by the webhook right after a billing event and by the daily job (functions/src/credits-sync.ts).
 */
export async function syncAccount(uid: string): Promise<SyncResult> {
  return syncSubject({ kind: 'user', uid });
}

/** Empresa pool: monthly plan grant from the org's billing (Stripe or manual contract), rollover, expiry. */
export async function syncOrg(orgId: string): Promise<SyncResult> {
  const owner = String((await db().collection('orgs').doc(orgId).get()).get('ownerUid') ?? '');
  return syncSubject({ kind: 'org', orgId, memberUid: owner || 'system' });
}

async function syncSubject(subject: Subject): Promise<SyncResult> {
  const uid = subject.kind === 'user' ? subject.uid : `org:${subject.orgId}`;
  const inboxQ = subject.kind === 'user'
    ? inbox().where('uid', '==', subject.uid).where('processedAt', '==', null)
    : inbox().where('orgId', '==', subject.orgId).where('processedAt', '==', null);
  return db().runTransaction(async tx => {
    const [l, pending] = await Promise.all([
      load(txGetter(tx), subject, { uid: subject.kind === 'user' ? subject.uid : subject.memberUid }),
      tx.get(inboxQ),
    ]);
    const now = Date.now();
    const roll = rollPeriod(l.account, l.buckets, now, { grantPlan: l.ctx.grantPlan, anchor: l.ctx.anchor });
    const created = [...roll.created];
    let packs = 0, signaturePacks = 0;
    for (const d of pending.docs) {
      const amount = Math.max(0, Math.floor(Number(d.get('amount')) || 0));
      const at = toMs(d.get('createdAt')) ?? now;
      if (amount > 0 && d.get('kind') === 'credits') {
        created.push({ id: `pack_${d.id}`, source: 'pack', amount, remaining: amount, grantedAt: at, expiresAt: packExpiry(at), grantKey: d.id });
        packs += amount;
      } else if (amount > 0 && d.get('kind') === 'signatures') {
        tx.set(l.accountRef.collection('signature_packs').doc(d.id), { amount, remaining: amount, grantedAt: at, expiresAt: signaturePackExpiry(at), createdAt: FieldValue.serverTimestamp() });
        signaturePacks += amount;
      }
    }
    if (!roll.rolled && !pending.size && l.existed) return { uid, rolled: false, planGranted: 0, packs: 0, signaturePacks: 0 };

    const all = withRoll(l.buckets, { ...roll, created });
    const balance = all.filter(b => b.remaining > 0 && (b.expiresAt === null || b.expiresAt > now)).reduce((n, b) => n + b.remaining, 0);
    writeBuckets(tx, l.accountRef, created, new Map(), roll.closed);
    writeAccount(tx, l, roll.account, balance, subject);
    for (const d of pending.docs) tx.update(d.ref, { processedAt: FieldValue.serverTimestamp() });
    for (const b of created) {
      tx.set(ledger().doc(ledgerIdFor(l.sid, `grant:${b.id}`)), {
        subjectId: l.sid, subject, actorUid: subject.kind === 'user' ? subject.uid : 'system', space: subject.kind === 'user' ? 'personal' : subject.orgId, action: `grant_${b.source}`, delta: b.amount,
        breakdown: [{ bucketId: b.id, source: b.source, amount: b.amount }], enforced: false, mode: creditsMode(), status: 'grant',
        planId: roll.account.planId, createdAt: FieldValue.serverTimestamp(),
      });
    }
    return { uid, rolled: roll.rolled, planGranted: roll.created.filter(b => b.source === 'plan').reduce((n, b) => n + b.amount, 0), packs, signaturePacks };
  });
}

/** Organisations the daily job looks at: an active / paying subscription or manual contract. */
export async function syncOrgCandidates(): Promise<string[]> {
  const s = await db().collection('orgs').where('billing.status', 'in', ['active', 'trialing', 'past_due', 'unpaid']).select().get();
  return s.docs.map(d => d.id);
}

/** Accounts the daily job looks at: paid subscriptions and anyone with an unprocessed purchase. */
export async function syncCandidates(): Promise<string[]> {
  const [subs, pending] = await Promise.all([
    db().collection('users').where('billing.status', 'in', ['active', 'trialing', 'past_due', 'unpaid']).select().get(),
    inbox().where('processedAt', '==', null).limit(500).get(),
  ]);
  return [...new Set([...subs.docs.map(d => d.id), ...pending.docs.map(d => String(d.get('uid')))])].filter(Boolean);
}

export class SignatureQuotaError extends Error {
  readonly code = 'signature_quota';
  readonly status = 402;
  constructor(readonly allowance: number, readonly used: number) {
    super('Has agotado los envíos a firma de este mes. Compra un pack de envíos para seguir enviando.');
  }
}

/**
 * One Firma Avocat send (D3): the period's allowance, then a signature pack. Own DocuSign and manual
 * signing never call this. Shadow: counted, never blocks. Returns a ledger id for refundSignature().
 */
export async function consumeSignatureSend(actor: Actor, key: string, meta: ChargeMeta, subjectIn?: Subject): Promise<{ ledgerId: string | null; source: string; wouldBlock: boolean }> {
  const mode = creditsMode();
  if (mode === 'off') return { ledgerId: null, source: 'off', wouldBlock: false };
  const subject: Subject = subjectIn ?? { kind: 'user', uid: actor.uid };
  const sid = subjectIdOf(subject);
  const ledgerId = ledgerIdFor(sid, `sig:${key}`);
  const ledgerRef = ledger().doc(ledgerId);
  return db().runTransaction(async tx => {
    const existing = await tx.get(ledgerRef);
    const l = await load(txGetter(tx), subject, actor);
    if (existing.exists && existing.get('status') !== 'refunded') return { ledgerId, source: String(existing.get('sigSource')), wouldBlock: existing.get('wouldBlock') === true };
    const now = Date.now();
    const roll = rollPeriod(l.account, l.buckets, now, { grantPlan: l.ctx.grantPlan, anchor: l.ctx.anchor });
    const used = sigUsedIn(l, roll.account);
    const d = planSignatureUse({ allowance: l.ctx.sendsAllowance, used, packs: l.sigPacks, now, mode, exempt: l.exempt });
    if (!d.ok) throw new SignatureQuotaError(d.allowance, d.used);
    if (roll.rolled) writeBuckets(tx, l.accountRef, roll.created, new Map(), roll.closed);
    const balance = withRoll(l.buckets, roll).filter(b => b.remaining > 0 && (b.expiresAt === null || b.expiresAt > now)).reduce((n, b) => n + b.remaining, 0);
    writeAccount(tx, l, roll.account, balance, subject, d.usedAfter);
    if (d.source === 'pack' && d.packId) {
      const p = l.sigPacks.find(x => x.id === d.packId)!;
      tx.update(l.accountRef.collection('signature_packs').doc(p.id), { remaining: p.remaining - 1 });
    }
    const enforced = mode === 'enforce' && !l.exempt;
    tx.set(ledgerRef, {
      subjectId: sid, subject, actorUid: actor.uid, space: subject.kind === 'user' ? 'personal' : subject.orgId, action: 'firma-cupo', cost: 0, delta: 0,
      sigSource: d.source, packId: d.packId ?? null, wouldBlock: d.wouldBlock, enforced, mode, status: enforced ? 'charged' : 'shadow',
      plan: (l.user.plan as string | undefined) ?? null, planId: roll.account.planId, idempotencyKey: key, meta, createdAt: FieldValue.serverTimestamp(),
    });
    return { ledgerId, source: d.source, wouldBlock: d.wouldBlock };
  });
}

/** Gives a send back (the provider failed before the envelope existed). */
export async function refundSignature(ledgerId: string): Promise<void> {
  const ref = ledger().doc(ledgerId);
  await db().runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('status') === 'refunded') return;
    const accountRef = accounts().doc(String(snap.get('subjectId')));
    const src = snap.get('sigSource');
    const packId = snap.get('packId') as string | null;
    const packRef = packId ? accountRef.collection('signature_packs').doc(packId) : null;
    const pack = packRef ? await tx.get(packRef) : null;
    if (src === 'pack' && packRef && pack?.exists) tx.update(packRef, { remaining: FieldValue.increment(1) });
    else if (src === 'allowance' || src === 'none') tx.set(accountRef, { signatures: { used: FieldValue.increment(-1) } }, { merge: true });
    tx.update(ref, { status: 'refunded', refundedAt: FieldValue.serverTimestamp() });
  });
}
