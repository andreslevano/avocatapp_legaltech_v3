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
import {
  allowanceFor, applyParts, idempotencyOutcome, parseMode, planConsume, planRefund, rollPeriod, subjectIdOf, viewOf, withRoll,
  type Account, type Bucket, type CreditsMode, type CreditsView, type LedgerStatus, type Part, type Subject,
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

function accountFrom(subjectId: string, d: FirebaseFirestore.DocumentData | undefined, fresh: ReturnType<typeof allowanceFor>): Account {
  return {
    subjectId,
    // Plan changes (upgrade, cancel) apply from the next charge.
    monthly: fresh.monthly, fairUse: fresh.fairUse, planId: fresh.planId,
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
}

/** Reads everything a charge needs (inside the transaction: all reads before any write). */
type Getter = {
  (ref: DocumentReference): Promise<FirebaseFirestore.DocumentSnapshot>;
  (q: FirebaseFirestore.Query): Promise<FirebaseFirestore.QuerySnapshot>;
};
const txGetter = (tx: Transaction) => ((r: DocumentReference | FirebaseFirestore.Query) => tx.get(r as DocumentReference)) as Getter;
const plainGetter = ((r: DocumentReference | FirebaseFirestore.Query) => (r as DocumentReference).get()) as Getter;

async function load(get: Getter, subject: Subject, actor: Actor): Promise<Loaded> {
  if (subject.kind !== 'user') throw new Error('Organisation credit accounts arrive in phase 3.');
  const sid = subjectIdOf(subject);
  const accountRef = accounts().doc(sid);
  const [userSnap, accSnap, bucketSnap] = await Promise.all([
    get(db().collection('users').doc(subject.uid)),
    get(accountRef),
    get(accountRef.collection('buckets').where('remaining', '>', 0)),
  ]);
  const user = userSnap.data() ?? {};
  const pilot = isPilotUser(actor.email ?? (user.email as string | undefined) ?? null);
  const fresh = allowanceFor({
    plan: user.plan as string | undefined, planTier: user.planTier as string | undefined,
    billing: (user.billing ?? null) as { item?: string; status?: string } | null,
    accessAllowed: accessForUserDoc(user, { pilot }).allowed,
  });
  return {
    sid, accountRef, user, existed: accSnap.exists,
    account: accountFrom(sid, accSnap.data(), fresh),
    buckets: bucketSnap.docs.map(d => bucketFrom(d.id, d.data())),
    exempt: pilot || user.isAdmin === true,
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

function writeAccount(tx: Transaction, l: Loaded, a: Account, balance: number, subject: Subject) {
  tx.set(l.accountRef, {
    subject, monthly: a.monthly, fairUse: a.fairUse, planId: a.planId,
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
    const roll = rollPeriod(l.account, l.buckets, now, { grantPlan: true });
    const buckets = withRoll(l.buckets, roll);
    const d = planConsume({ account: roll.account, buckets, cost, now, mode, exempt: l.exempt, allowPartial: opts.allowPartial });
    if (!d.ok) throw new InsufficientCreditsError(d.balance, d.cost);

    const enforced = mode === 'enforce' && !l.exempt;
    const spent = d.breakdown.reduce((n, p) => n + p.amount, 0);
    writeBuckets(tx, l.accountRef, roll.created, applyParts(buckets, d.breakdown), roll.closed);
    const account: Account = { ...roll.account, usedThisPeriod: d.usedAfter, overageThisPeriod: roll.account.overageThisPeriod + d.overage };
    writeAccount(tx, l, account, d.balanceAfter, subject);
    tx.set(ledgerRef, {
      subjectId: sid, subject, actorUid: actor.uid, space: subject.kind === 'user' ? 'personal' : subject.orgId,
      action, cost, delta: -(spent + d.overage), breakdown: d.breakdown, overage: d.overage, uncovered: d.uncovered,
      wouldBlock: d.wouldBlock, enforced, mode, status: enforced ? 'charged' : 'shadow',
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
    tx.set(accountRef, {
      balance: FieldValue.increment(plan.restored),
      ...(samePeriod ? { usedThisPeriod: FieldValue.increment(-back), overageThisPeriod: FieldValue.increment(-overage) } : {}),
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
export async function viewFor(uid: string, email?: string | null): Promise<CreditsView> {
  const l = await load(plainGetter, { kind: 'user', uid }, { uid, email });
  return viewOf(l.account, l.buckets, Date.now());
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
