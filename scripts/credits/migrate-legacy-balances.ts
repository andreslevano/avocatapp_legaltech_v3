// Credit engine, phase 1: legacy users.creditos_disponibles → credit buckets (src/lib/credits/migration.ts).
// DRY RUN BY DEFAULT — prints what it would write (counts per plan, total credits, sample uids; no emails).
// Run it right before CREDITS_MODE=enforce, never while Particular still spends the legacy balance.
//
//   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/credits/migrate-legacy-balances.ts
//   … --uid <uid>            only one account
//   … --apply                writes (asks nothing else — make sure you mean it)
//
// Single Firebase project: this talks to PRODUCTION Firestore.

import { FieldValue } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase-admin';
import { planMigration, summarize, type MigrationPlan } from '@/lib/credits/migration';
import type { Bucket } from '@/lib/credits/core';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const apply = process.argv.includes('--apply');
const onlyUid = arg('--uid');

const toMs = (v: unknown): number | null => (typeof v === 'number' ? v : (v as { toMillis?: () => number })?.toMillis?.() ?? null);

(async () => {
  const users = onlyUid ? [await db().collection('users').doc(onlyUid).get()] : (await db().collection('users').get()).docs;
  const plans: MigrationPlan[] = [];
  const now = Date.now();
  for (const u of users) {
    if (!u.exists) continue;
    const bs = await db().collection('credit_accounts').doc(`u_${u.id}`).collection('buckets').get();
    const existing: Bucket[] = bs.docs.map(d => ({ id: d.id, source: d.get('source'), amount: d.get('amount') ?? 0, remaining: d.get('remaining') ?? 0, grantedAt: toMs(d.get('grantedAt')) ?? 0, expiresAt: toMs(d.get('expiresAt')) }));
    const p = planMigration({ uid: u.id, ...(u.data() as object) }, existing, now);
    if (p) plans.push(p);
  }
  const s = summarize(plans);
  console.log(`${apply ? 'APPLY' : 'DRY RUN (add --apply to write)'} — ${users.length} user doc(s) read`);
  console.log(`Accounts to migrate: ${s.users} · credits: ${s.credits} · legacy Autoservicio subscribers (phase 2): ${s.legacySubscribers}`);
  for (const [plan, v] of Object.entries(s.byPlan)) console.log(`  ${plan.padEnd(14)} ${String(v.users).padStart(5)} accounts  ${String(v.credits).padStart(7)} credits`);
  console.log('Sample:', plans.slice(0, 5).map(p => `${p.uid.slice(0, 6)}… ${p.plan} ${p.legacy}`).join(' · ') || '—');
  if (!apply) process.exit(0);

  for (const p of plans) {
    if (!p.buckets.length) continue;
    const acc = db().collection('credit_accounts').doc(`u_${p.uid}`);
    await db().runTransaction(async tx => {
      for (const b of p.buckets) tx.set(acc.collection('buckets').doc(b.id), { ...b, migratedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(acc, { subject: { kind: 'user', uid: p.uid }, migratedFromLegacy: p.legacy, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.set(db().collection('credit_ledger').doc(`migration_${p.uid}`), {
        subjectId: `u_${p.uid}`, subject: { kind: 'user', uid: p.uid }, actorUid: p.uid, space: 'personal',
        action: 'migration', delta: p.legacy, breakdown: p.buckets.map(b => ({ bucketId: b.id, source: b.source, amount: b.remaining })),
        enforced: false, status: 'grant', createdAt: FieldValue.serverTimestamp(),
      });
    });
  }
  console.log(`✓ migrated ${plans.filter(p => p.buckets.length).length} account(s)`);
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
