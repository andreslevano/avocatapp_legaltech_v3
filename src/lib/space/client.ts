// The active space in the browser (phase 3). Data helpers take an OWNER KEY (`useSpace().ownerKey`):
// the user's uid in the personal space, `org:{orgId}` in an organisation. This module turns a key into
// the right Firestore filters, new-record fields and Storage root, so the rules can prove every query:
//   personal → where userId == uid
//   org      → where orgId == X (scope 'all');  scope 'assigned' → (assignees ∋ uid) ∪ (createdBy == uid)
// The runtime (uid + scope) is set by SpaceProvider (src/contexts/SpaceContext.tsx).

import {
  collection, getDocs, onSnapshot, query, where,
  type DocumentData, type QueryConstraint, type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import { isOrgOwnerKey, orgIdFromKey, type OrgScope } from '@/lib/orgs/core';

interface Runtime { uid: string | null; orgId: string | null; scope: OrgScope; seesAll: boolean }
let runtime: Runtime = { uid: null, orgId: null, scope: 'all', seesAll: true };

export function setSpaceRuntime(r: Runtime) { runtime = r; }

const currentUid = () => runtime.uid ?? auth?.currentUser?.uid ?? null;

/** Collections where scope 'assigned' applies (case work). Others are shared with every member. */
const SCOPED = new Set(['cases', 'documents', 'contracts', 'signature_requests']);

/**
 * Filter sets for "the records of this owner key" (one query each, results merged). `field` is the
 * personal owner field (userId; ownerId for data_requests / negotiations).
 */
export function ownerFilters(coll: string, key: string, field: 'userId' | 'ownerId' = 'userId'): QueryConstraint[][] {
  if (!isOrgOwnerKey(key)) return [[where(field, '==', key)]];
  const orgId = orgIdFromKey(key)!;
  const uid = currentUid();
  const assignedOnly = SCOPED.has(coll) && runtime.orgId === orgId && !runtime.seesAll && uid;
  if (!assignedOnly) return [[where('orgId', '==', orgId)]];
  return [
    [where('orgId', '==', orgId), where('assignees', 'array-contains', uid)],
    [where('orgId', '==', orgId), where('createdBy', '==', uid)],
  ];
}

/** Runs the owner query (+ extra filters) and merges the results (dedup by id). */
export async function getOwnedDocs(coll: string, key: string, extra: QueryConstraint[] = [], field: 'userId' | 'ownerId' = 'userId'): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  if (!db) return [];
  const snaps = await Promise.all(ownerFilters(coll, key, field).map(f => getDocs(query(collection(db!, coll), ...f, ...extra))));
  const seen = new Map<string, QueryDocumentSnapshot<DocumentData>>();
  for (const s of snaps) for (const d of s.docs) seen.set(d.id, d);
  return [...seen.values()];
}

/** Live version of getOwnedDocs. */
export function watchOwnedDocs(coll: string, key: string, extra: QueryConstraint[], cb: (docs: QueryDocumentSnapshot<DocumentData>[]) => void, onError?: (e: Error) => void, field: 'userId' | 'ownerId' = 'userId'): () => void {
  if (!db) { cb([]); return () => {}; }
  const sets = ownerFilters(coll, key, field);
  const parts: QueryDocumentSnapshot<DocumentData>[][] = sets.map(() => []);
  const emit = () => {
    const seen = new Map<string, QueryDocumentSnapshot<DocumentData>>();
    for (const p of parts) for (const d of p) seen.set(d.id, d);
    cb([...seen.values()]);
  };
  const unsubs = sets.map((f, i) => onSnapshot(query(collection(db!, coll), ...f, ...extra), s => { parts[i] = s.docs; emit(); }, e => onError?.(e)));
  return () => unsubs.forEach(u => u());
}

/** Fields for a new record created by the signed-in user under this owner key. */
export function ownerFields(key: string): { userId: string; orgId?: string; createdBy?: string } {
  if (!isOrgOwnerKey(key)) return { userId: key };
  const uid = currentUid();
  if (!uid) throw new Error('Not signed in');
  return { userId: key, orgId: orgIdFromKey(key)!, createdBy: uid };
}

/** Storage root for files of this owner key: users/{uid} or orgs/{orgId}. */
export const storageRootFor = (key: string) => (isOrgOwnerKey(key) ? `orgs/${orgIdFromKey(key)}` : `users/${key}`);

/** Is this record in the personal space of `uid`? (records loaded by id, e.g. /cases/[id]). */
export const isOwnedBy = (rec: { userId?: string; ownerId?: string } | null | undefined, key: string) => !!rec && (rec.userId ?? rec.ownerId) === key;
