// Firestore rules — credit engine (src/lib/credits): the owner reads their account, buckets and
// ledger; nobody writes from the client (only the server, Admin SDK). Org accounts stay denied (phase 3).
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { test } from '@playwright/test';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';

let env: RulesTestEnvironment;
test.beforeAll(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-avocat',
    firestore: { rules: readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8'), host, port: Number(port) },
  });
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'credit_accounts/u_alice'), { balance: 600, monthly: 600 });
    await setDoc(doc(db, 'credit_accounts/u_alice/buckets/plan_2026-11-01'), { source: 'plan', amount: 600, remaining: 600 });
    await setDoc(doc(db, 'credit_accounts/u_bob'), { balance: 20 });
    await setDoc(doc(db, 'credit_accounts/o_acme'), { balance: 2000 });
    await setDoc(doc(db, 'credit_ledger/a1'), { subjectId: 'u_alice', action: 'consulta', delta: -1 });
    await setDoc(doc(db, 'credit_ledger/b1'), { subjectId: 'u_bob', action: 'documento', delta: -3 });
  });
});
test.afterAll(async () => { await env?.cleanup(); });

test('owner reads their own account, buckets and ledger', async () => {
  const db = env.authenticatedContext('alice').firestore();
  await assertSucceeds(getDoc(doc(db, 'credit_accounts/u_alice')));
  await assertSucceeds(getDoc(doc(db, 'credit_accounts/u_alice/buckets/plan_2026-11-01')));
  await assertSucceeds(getDoc(doc(db, 'credit_ledger/a1')));
  await assertSucceeds(getDocs(query(collection(db, 'credit_ledger'), where('subjectId', '==', 'u_alice'))));
});

test("nobody reads another subject's credits (users or organisations)", async () => {
  const db = env.authenticatedContext('alice').firestore();
  await assertFails(getDoc(doc(db, 'credit_accounts/u_bob')));
  await assertFails(getDoc(doc(db, 'credit_accounts/o_acme')));
  await assertFails(getDoc(doc(db, 'credit_ledger/b1')));
  await assertFails(getDocs(collection(db, 'credit_ledger')));
  const anon = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anon, 'credit_accounts/u_alice')));
});

test('no client writes, not even by the owner', async () => {
  const db = env.authenticatedContext('alice').firestore();
  await assertFails(updateDoc(doc(db, 'credit_accounts/u_alice'), { balance: 99999 }));
  await assertFails(setDoc(doc(db, 'credit_accounts/u_alice/buckets/free'), { source: 'grant', amount: 1000, remaining: 1000 }));
  await assertFails(updateDoc(doc(db, 'credit_accounts/u_alice/buckets/plan_2026-11-01'), { remaining: 600 }));
  await assertFails(setDoc(doc(db, 'credit_ledger/x'), { subjectId: 'u_alice', delta: 1000 }));
  await assertFails(updateDoc(doc(db, 'credit_ledger/a1'), { delta: 0 }));
  await assertFails(deleteDoc(doc(db, 'credit_ledger/a1')));
});
