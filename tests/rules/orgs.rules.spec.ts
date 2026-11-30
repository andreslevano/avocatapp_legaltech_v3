// Firestore rules — Empresa organisations (phase 3, src/lib/orgs). Org data: userId/ownerId = 'org:{orgId}',
// orgId, createdBy. Membership in orgs/{orgId}/members/{uid} (status 'active'). Every org/member/invite
// write is server-only. Personal data never shows in the org space, and vice versa.
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { test } from '@playwright/test';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore';

let env: RulesTestEnvironment;
const K = 'org:acme01';
const member = (role: string, scope = 'all', status = 'active') => ({ role, scope, status, email: `${role}@acme.es` });

test.beforeAll(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-avocat',
    firestore: { rules: readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8'), host, port: Number(port) },
  });
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'orgs/acme01'), { name: 'Acme', planTier: 'EmpresaInicial', ownerUid: 'owner' });
    await setDoc(doc(db, 'orgs/acme01/members/owner'), member('owner'));
    await setDoc(doc(db, 'orgs/acme01/members/admin'), member('admin'));
    await setDoc(doc(db, 'orgs/acme01/members/editor'), member('editor'));
    await setDoc(doc(db, 'orgs/acme01/members/viewer'), member('viewer'));
    await setDoc(doc(db, 'orgs/acme01/members/assigned'), member('editor', 'assigned'));
    await setDoc(doc(db, 'orgs/acme01/members/gone'), member('editor', 'all', 'removed'));
    await setDoc(doc(db, 'orgs/other9/members/outsider'), member('owner'));

    await setDoc(doc(db, 'cases/orgCaseA'), { userId: K, orgId: 'acme01', createdBy: 'editor', title: 'A', assignees: ['assigned'] });
    await setDoc(doc(db, 'cases/orgCaseB'), { userId: K, orgId: 'acme01', createdBy: 'editor', title: 'B', assignees: [] });
    await setDoc(doc(db, 'cases/orgCaseMine'), { userId: K, orgId: 'acme01', createdBy: 'assigned', title: 'mine' });
    await setDoc(doc(db, 'cases/editorPersonal'), { userId: 'editor', title: 'personal' });
    await setDoc(doc(db, 'clients/orgClient'), { userId: K, orgId: 'acme01', createdBy: 'editor', name: 'Cliente' });
    await setDoc(doc(db, 'documents/orgDoc'), { userId: K, orgId: 'acme01', createdBy: 'editor', name: 'd.pdf', caseId: 'orgCaseA', assignees: ['assigned'] });
    await setDoc(doc(db, 'folders/orgFolder'), { userId: K, orgId: 'acme01', createdBy: 'editor', name: 'Org', parentId: null, ancestors: [], depth: 1 });
    await setDoc(doc(db, 'folders/personalFolder'), { userId: 'editor', name: 'Mía', parentId: null, ancestors: [], depth: 1 });
    await setDoc(doc(db, 'contracts/orgContract'), { userId: K, orgId: 'acme01', createdBy: 'editor', assignees: [] });
    await setDoc(doc(db, 'negotiations/orgNeg'), { ownerId: K, orgId: 'acme01', createdBy: 'editor' });
    await setDoc(doc(db, 'credit_accounts/o_acme01'), { balance: 2000 });
    await setDoc(doc(db, 'credit_accounts/o_acme01/buckets/plan'), { remaining: 2000 });
    await setDoc(doc(db, 'credit_ledger/l1'), { subjectId: 'o_acme01', space: 'acme01', actorUid: 'editor', delta: -3 });
    await setDoc(doc(db, 'credit_ledger/l2'), { subjectId: 'o_acme01', space: 'acme01', actorUid: 'viewer', delta: -1 });
    await setDoc(doc(db, 'users/editor'), { plan: 'Abogados', orgIds: ['acme01'], activeSpace: { kind: 'org', orgId: 'acme01' } });
    await setDoc(doc(db, 'org_invites/h1'), { orgId: 'acme01', email: 'x@acme.es' });
    await setDoc(doc(db, 'org_proposals/acme01_x'), { orgId: 'acme01', uid: 'x' });
  });
});
test.afterAll(async () => { await env?.cleanup(); });

const as = (uid: string) => env.authenticatedContext(uid).firestore();

test('members read the organisation; outsiders, removed members and anonymous do not', async () => {
  await assertSucceeds(getDoc(doc(as('viewer'), 'orgs/acme01')));
  await assertFails(getDoc(doc(as('outsider'), 'orgs/acme01')));
  await assertFails(getDoc(doc(as('gone'), 'orgs/acme01')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'orgs/acme01')));
});

test('membership docs: managers read all, a member only their own; nobody writes from the client', async () => {
  await assertSucceeds(getDocs(collection(as('admin'), 'orgs/acme01/members')));
  await assertFails(getDocs(collection(as('editor'), 'orgs/acme01/members')));
  await assertSucceeds(getDoc(doc(as('editor'), 'orgs/acme01/members/editor')));
  await assertFails(updateDoc(doc(as('owner'), 'orgs/acme01/members/editor'), { role: 'admin' }));
  await assertFails(setDoc(doc(as('outsider'), 'orgs/acme01/members/outsider'), member('owner')));
  await assertFails(updateDoc(doc(as('owner'), 'orgs/acme01'), { seatsIncluded: 99 }));
  await assertFails(getDoc(doc(as('owner'), 'org_invites/h1')));
  await assertFails(getDoc(doc(as('owner'), 'org_proposals/acme01_x')));
  await assertFails(setDoc(doc(as('x'), 'org_proposals/acme01_x'), { orgId: 'acme01', uid: 'x', status: 'approved' }));
});

test('users cannot grant themselves an org (orgIds / activeSpace are server-only)', async () => {
  await assertFails(updateDoc(doc(as('editor'), 'users/editor'), { orgIds: ['acme01', 'other9'] }));
  await assertFails(updateDoc(doc(as('editor'), 'users/editor'), { activeSpace: { kind: 'org', orgId: 'other9' } }));
  await assertFails(setDoc(doc(as('newbie'), 'users/newbie'), { name: 'N', createdAt: serverTimestamp(), orgIds: ['acme01'] }));
});

test('scope all: list org cases by orgId; scope assigned: only assigned or own cases', async () => {
  await assertSucceeds(getDocs(query(collection(as('viewer'), 'cases'), where('orgId', '==', 'acme01'))));
  await assertFails(getDocs(query(collection(as('assigned'), 'cases'), where('orgId', '==', 'acme01'))));
  await assertSucceeds(getDocs(query(collection(as('assigned'), 'cases'), where('orgId', '==', 'acme01'), where('assignees', 'array-contains', 'assigned'))));
  await assertSucceeds(getDocs(query(collection(as('assigned'), 'cases'), where('orgId', '==', 'acme01'), where('createdBy', '==', 'assigned'))));
  await assertSucceeds(getDoc(doc(as('assigned'), 'cases/orgCaseA')));
  await assertSucceeds(getDoc(doc(as('assigned'), 'cases/orgCaseMine')));
  await assertFails(getDoc(doc(as('assigned'), 'cases/orgCaseB')));
  await assertSucceeds(getDoc(doc(as('assigned'), 'documents/orgDoc')));
});

test('space isolation: org data never through personal rules; personal data never through org membership', async () => {
  await assertFails(getDoc(doc(as('admin'), 'cases/editorPersonal')));                 // a colleague's personal case
  await assertFails(getDoc(doc(as('outsider'), 'cases/orgCaseB')));
  await assertFails(getDoc(doc(as('gone'), 'cases/orgCaseB')));                         // left the org → no access
  await assertFails(getDocs(query(collection(as('outsider'), 'cases'), where('orgId', '==', 'acme01'))));
  await assertSucceeds(getDocs(query(collection(as('editor'), 'cases'), where('userId', '==', 'editor'))));
});

test('roles: editors create and edit; viewers only read; creator/owner key/org can not be forged', async () => {
  const ok = { userId: K, orgId: 'acme01', createdBy: 'editor', title: 'Nuevo' };
  await assertSucceeds(setDoc(doc(as('editor'), 'cases/new1'), ok));
  await assertFails(setDoc(doc(as('viewer'), 'cases/new2'), { ...ok, createdBy: 'viewer' }));
  await assertFails(setDoc(doc(as('editor'), 'cases/new3'), { ...ok, createdBy: 'owner' }));               // creator forged
  await assertFails(setDoc(doc(as('editor'), 'cases/new4'), { ...ok, userId: 'editor' }));                  // key ≠ org
  await assertFails(setDoc(doc(as('outsider'), 'cases/new5'), { ...ok, createdBy: 'outsider' }));
  await assertFails(setDoc(doc(as('editor'), 'cases/new6'), { ...ok, assignees: ['editor'] }));             // server-only
  await assertFails(setDoc(doc(as('editor'), 'documents/a1'), { ...ok, name: 'x', caseId: 'orgCaseA', assignees: ['editor'] }));   // not the case's list
  await assertSucceeds(setDoc(doc(as('editor'), 'documents/a2'), { ...ok, name: 'x', caseId: 'orgCaseA', assignees: ['assigned'] })); // copy of the case's
  await assertFails(setDoc(doc(as('editor'), 'cases/new7'), { userId: 'editor', orgId: 'acme01', title: 'mixed' }));
  await assertSucceeds(updateDoc(doc(as('editor'), 'cases/orgCaseB'), { title: 'B2' }));
  await assertFails(updateDoc(doc(as('viewer'), 'cases/orgCaseB'), { title: 'B3' }));
  await assertFails(updateDoc(doc(as('admin'), 'cases/orgCaseB'), { assignees: ['admin'] }));
  await assertFails(updateDoc(doc(as('admin'), 'cases/orgCaseB'), { orgId: 'other9', userId: 'org:other9' }));
  await assertFails(updateDoc(doc(as('editor'), 'cases/editorPersonal'), { orgId: 'acme01', userId: K }));  // move personal → org
  await assertFails(deleteDoc(doc(as('viewer'), 'cases/orgCaseB')));
  await assertSucceeds(deleteDoc(doc(as('editor'), 'cases/new1')));
});

test('clients and folders are shared with every member; documents can only go into a folder of the same space', async () => {
  await assertSucceeds(getDoc(doc(as('assigned'), 'clients/orgClient')));
  await assertSucceeds(getDocs(query(collection(as('viewer'), 'folders'), where('orgId', '==', 'acme01'))));
  const d = { userId: K, orgId: 'acme01', createdBy: 'editor', name: 'x.pdf' };
  await assertSucceeds(setDoc(doc(as('editor'), 'documents/inOrgFolder'), { ...d, folderId: 'orgFolder' }));
  await assertFails(setDoc(doc(as('editor'), 'documents/inPersonalFolder'), { ...d, folderId: 'personalFolder' }));
  await assertFails(setDoc(doc(as('editor'), 'documents/personalInOrgFolder'), { userId: 'editor', name: 'p.pdf', folderId: 'orgFolder' }));
  await assertSucceeds(setDoc(doc(as('editor'), 'folders/orgSub'), { userId: K, orgId: 'acme01', createdBy: 'editor', name: 'Sub', parentId: 'orgFolder', ancestors: ['orgFolder'], depth: 2 }));
  await assertFails(setDoc(doc(as('editor'), 'folders/mixSub'), { userId: K, orgId: 'acme01', createdBy: 'editor', name: 'Sub', parentId: 'personalFolder', ancestors: ['personalFolder'], depth: 2 }));
});

test('server-written org collections: members read, nobody writes', async () => {
  await assertSucceeds(getDoc(doc(as('viewer'), 'contracts/orgContract')));
  await assertSucceeds(getDoc(doc(as('viewer'), 'negotiations/orgNeg')));
  await assertFails(getDoc(doc(as('outsider'), 'negotiations/orgNeg')));
  await assertFails(updateDoc(doc(as('owner'), 'contracts/orgContract'), { userId: 'owner' }));
});

test('pooled credits: members see the balance; managers the buckets and every entry; members their own entries', async () => {
  await assertSucceeds(getDoc(doc(as('viewer'), 'credit_accounts/o_acme01')));
  await assertFails(getDoc(doc(as('outsider'), 'credit_accounts/o_acme01')));
  await assertFails(getDoc(doc(as('editor'), 'credit_accounts/o_acme01/buckets/plan')));
  await assertSucceeds(getDoc(doc(as('admin'), 'credit_accounts/o_acme01/buckets/plan')));
  await assertSucceeds(getDocs(query(collection(as('admin'), 'credit_ledger'), where('subjectId', '==', 'o_acme01'), where('space', '==', 'acme01'))));
  await assertSucceeds(getDoc(doc(as('editor'), 'credit_ledger/l1')));
  await assertFails(getDoc(doc(as('editor'), 'credit_ledger/l2')));
  await assertFails(setDoc(doc(as('owner'), 'credit_accounts/o_acme01/buckets/free'), { remaining: 9999 }));
});

test('portal: share lists, externals and comments are server-only', async () => {
  await assertFails(updateDoc(doc(as('editor'), 'documents/orgDoc'), { sharedWithEmails: ['spy@x.com'] }));
  await assertFails(setDoc(doc(as('editor'), 'documents/sh1'), { userId: K, orgId: 'acme01', createdBy: 'editor', name: 'x', sharedWithEmails: ['a@b.es'] }));
  await assertFails(setDoc(doc(as('editor'), 'documents/sh2'), { userId: 'editor', name: 'x', sharedWithEmails: ['a@b.es'] }));
  await assertFails(setDoc(doc(as('owner'), 'org_externals/e1'), { orgId: 'acme01', email: 'a@b.es', status: 'active' }));
  await assertFails(getDocs(query(collection(as('owner'), 'org_externals'), where('orgId', '==', 'acme01'))));
  await assertFails(setDoc(doc(as('editor'), 'document_comments/c1'), { documentId: 'orgDoc', text: 'hola' }));
});

