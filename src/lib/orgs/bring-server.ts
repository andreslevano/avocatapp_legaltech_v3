// "Trae tu trabajo" — server (Admin SDK). See bring-core.ts for the rules.
//   GET  inventory: the caller's personal clients / cases / documents, what is already in the company,
//        the preselected default and whether the prompt was closed
//   POST bring: copy (default) or move the selection (+ its closure) into the org, files included

import { randomUUID } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { db, storage } from '@/lib/firebase-admin';
import { firebaseDownloadUrl } from '@/lib/signatures/filing';
import { canWrite } from './core';
import { getMember, getOrg, OrgError } from './server';
import {
  BRING_MAX, bringClosure, bringCount, bringDefault, isAnchored, isOwnFile, isPersonalOf, orgRecord, orgStoragePath, pathFromDownloadUrl,
  type BringKind, type BringMode, type BringSelection,
} from './bring-core';

const bucketName = () => process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || 'avocat-legaltech-v3.firebasestorage.app';
const KINDS: BringKind[] = ['clients', 'cases', 'documents'];
type Rec = Record<string, unknown> & { id: string };

async function requireWriter(orgId: string, uid: string) {
  const [org, me] = await Promise.all([getOrg(orgId), getMember(orgId, uid)]);
  if (!org || !me || !canWrite(me)) throw new OrgError('forbidden', 'Necesitas permiso de edición en la empresa para traer tu trabajo.', 403);
  const raw = (await db().collection('orgs').doc(orgId).get()).data() ?? {};
  const domains = (Array.isArray(raw.verifiedDomains) && raw.verifiedDomains.length ? raw.verifiedDomains : raw.domains ?? []) as string[];
  return { org, me, domains };
}

/** The caller's personal records, and personal id → org id of what was already brought (copies). */
async function load(orgId: string, uid: string) {
  const personal = await Promise.all(KINDS.map(k => db().collection(k).where('userId', '==', uid).get()));
  const brought = await Promise.all(KINDS.map(k => db().collection(k).where('orgId', '==', orgId).where('broughtFrom.uid', '==', uid).select('broughtFrom').get()));
  const recs = (i: number) => personal[i].docs.map(d => ({ id: d.id, ...d.data() }) as Rec).filter(r => isPersonalOf(r, uid));
  const map = (i: number) => new Map(brought[i].docs.map(d => [String((d.get('broughtFrom') as { id?: string })?.id ?? ''), d.id] as const).filter(([k]) => k));
  return {
    clients: recs(0), cases: recs(1), documents: recs(2),
    already: { clients: map(0), cases: map(1), documents: map(2) },
  };
}

const str = (v: unknown) => (typeof v === 'string' ? v : null);

export async function bringInventory(orgId: string, uid: string, email: string | null) {
  const { org, me, domains } = await requireWriter(orgId, uid);
  const [data, memberSnap] = await Promise.all([load(orgId, uid), db().collection('orgs').doc(orgId).collection('members').doc(uid).get()]);
  const docsOf = (pred: (d: Rec) => boolean) => data.documents.filter(pred).length;
  return {
    org: { id: org.id, name: org.name },
    default: bringDefault(me.role, email, domains),
    promptClosed: !!memberSnap.get('bringPromptClosedAt'),
    clients: data.clients.map(c => ({
      id: c.id, name: str(c.name) ?? 'Cliente', brought: data.already.clients.has(c.id),
      cases: data.cases.filter(x => x.clientId === c.id).length, documents: docsOf(d => d.clientId === c.id),
    })),
    cases: data.cases.map(c => ({
      id: c.id, title: str(c.title) ?? 'Caso', clientId: str(c.clientId), brought: data.already.cases.has(c.id),
      documents: docsOf(d => d.caseId === c.id),
    })),
    documents: data.documents.map(d => ({
      id: d.id, name: str(d.name) ?? 'Documento', caseId: str(d.caseId), clientId: str(d.clientId), brought: data.already.documents.has(d.id),
    })),
  };
}

export async function closeBringPrompt(orgId: string, uid: string) {
  await requireWriter(orgId, uid);
  await db().collection('orgs').doc(orgId).collection('members').doc(uid).set({ bringPromptClosedAt: FieldValue.serverTimestamp() }, { merge: true });
}

export function cleanSelection(b: Record<string, unknown>): { sel: BringSelection; mode: BringMode } {
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x)).slice(0, 5000) : []);
  return {
    sel: { clients: ids(b.clients), cases: ids(b.cases), documents: ids(b.documents), clientCases: b.clientCases !== false },
    mode: b.mode === 'move' ? 'move' : 'copy',
  };
}

async function copyFile(from: string, to: string): Promise<string> {
  const bucket = storage().bucket(bucketName());
  const token = randomUUID();
  await bucket.file(from).copy(bucket.file(to), { metadata: { firebaseStorageDownloadTokens: token } });
  return firebaseDownloadUrl(bucketName(), to, token);
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

export async function bringToOrg(orgId: string, uid: string, sel: BringSelection, mode: BringMode) {
  await requireWriter(orgId, uid);
  const data = await load(orgId, uid);
  const want = bringClosure(sel, data);
  // A copy already in the company isn't copied again (its id is still used for links).
  if (mode === 'copy') for (const k of KINDS) for (const id of [...want[k]]) if (data.already[k].has(id)) want[k].delete(id);
  const total = bringCount(want);
  if (total === 0) return { clients: 0, cases: 0, documents: 0, copiedInstead: 0, filesFailed: 0 };
  if (total > BRING_MAX) throw new OrgError('too_many', `Son ${total} elementos; trae como máximo ${BRING_MAX} cada vez (elige una parte y repite).`, 400, { total, max: BRING_MAX });

  const col = (k: BringKind) => db().collection(k);
  const byId = { clients: new Map(data.clients.map(r => [r.id, r])), cases: new Map(data.cases.map(r => [r.id, r])), documents: new Map(data.documents.map(r => [r.id, r])) };
  const ids = { clients: new Map(data.already.clients), cases: new Map(data.already.cases) };
  const moves = (k: BringKind, r: Rec) => mode === 'move' && !(k === 'documents' && isAnchored(r));
  for (const k of ['clients', 'cases'] as const) for (const id of want[k]) ids[k].set(id, moves(k, byId[k].get(id)!) ? id : col(k).doc().id);

  const at = Date.now();
  const writes: { k: BringKind; id: string; rec: Record<string, unknown> }[] = [];
  const oldFiles: string[] = [];
  let copiedInstead = 0, filesFailed = 0;

  for (const k of ['clients', 'cases'] as const) {
    for (const id of want[k]) writes.push({ k, id: ids[k].get(id)!, rec: orgRecord(k, byId[k].get(id)!, { orgId, uid, sourceId: id, at, ids }) });
  }
  const docs = [...want.documents].map(id => byId.documents.get(id)!);
  await pool(docs, 8, async d => {
    const moving = moves('documents', d);
    if (mode === 'move' && !moving) copiedInstead++;
    const rec = orgRecord('documents', d, { orgId, uid, sourceId: d.id, at, ids });
    const caseId = (rec.caseId as string | null) ?? null;
    const main = str(d.storagePath);
    const pdf = pathFromDownloadUrl(d.pdfDownloadUrl);
    try {
      if (isOwnFile(main, uid)) {
        const to = orgStoragePath(orgId, main!, caseId, at);
        rec.storagePath = to;
        rec.downloadUrl = await copyFile(main!, to);
        if (moving) oldFiles.push(main!);
      }
      if (pdf && isOwnFile(pdf, uid) && pdf !== main) {
        rec.pdfDownloadUrl = await copyFile(pdf, orgStoragePath(orgId, pdf, caseId, at));
        if (moving) oldFiles.push(pdf);
      }
    } catch (e) {
      // The record still travels with the original file links (they keep working); reported to the user.
      filesFailed++;
      console.warn('[orgs/bring] file copy failed', d.id, (e as Error).message);
    }
    writes.push({ k: 'documents', id: moving ? d.id : col('documents').doc().id, rec });
  });

  for (let i = 0; i < writes.length; i += 400) {
    const batch = db().batch();
    for (const w of writes.slice(i, i + 400)) batch.set(col(w.k).doc(w.id), { ...w.rec, updatedAt: FieldValue.serverTimestamp() });
    await batch.commit();
  }
  // Moved: the personal files go (the org has its own copies). Best effort.
  const bucket = storage().bucket(bucketName());
  await pool(oldFiles, 8, async p => { await bucket.file(p).delete().catch(() => undefined); });
  await db().collection('orgs').doc(orgId).collection('members').doc(uid).set({ bringPromptClosedAt: FieldValue.serverTimestamp() }, { merge: true });

  return { clients: want.clients.size, cases: want.cases.size, documents: want.documents.size, copiedInstead, filesFailed };
}
