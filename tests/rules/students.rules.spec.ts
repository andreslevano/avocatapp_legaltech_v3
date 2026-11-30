// Firestore rules — Estudiante plan (D4): academic only (no cases or clients); studentVerification is
// written only by the server (POST /api/students/verification, admin approval).
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { test } from '@playwright/test';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';

let env: RulesTestEnvironment;
test.beforeAll(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-avocat',
    firestore: { rules: readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8'), host, port: Number(port) },
  });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'users/student'), { plan: 'Estudiantes', email: 's@ucm.es' });
    await setDoc(doc(ctx.firestore(), 'users/lawyer'), { plan: 'Abogados', email: 'l@x.es' });
  });
});
test.afterAll(async () => { await env?.cleanup(); });

test('Estudiante cannot create cases or clients; Abogado can', async () => {
  const s = env.authenticatedContext('student').firestore();
  await assertFails(setDoc(doc(s, 'cases/c1'), { userId: 'student', title: 'x' }));
  await assertFails(setDoc(doc(s, 'clients/k1'), { userId: 'student', name: 'x' }));
  const l = env.authenticatedContext('lawyer').firestore();
  await assertSucceeds(setDoc(doc(l, 'cases/c2'), { userId: 'lawyer', title: 'x' }));
  await assertSucceeds(setDoc(doc(l, 'clients/k2'), { userId: 'lawyer', name: 'x' }));
});

test('nobody verifies themselves', async () => {
  const s = env.authenticatedContext('student').firestore();
  await assertFails(updateDoc(doc(s, 'users/student'), { studentVerification: { status: 'verified' } }));
  const n = env.authenticatedContext('newbie').firestore();
  await assertFails(setDoc(doc(n, 'users/newbie'), { plan: 'Estudiantes', createdAt: serverTimestamp(), studentVerification: { status: 'verified' } }));
});
