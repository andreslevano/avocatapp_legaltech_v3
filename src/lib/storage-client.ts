import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { getOwnedDocs, ownerFields, storageRootFor, watchOwnedDocs } from '@/lib/space/client';
import { isOrgOwnerKey } from '@/lib/orgs/core';

/** Empresa case documents carry the case's assignees (scope 'assigned'; rules accept only an exact copy). */
async function caseAssignees(key: string, caseId: string | null | undefined): Promise<{ assignees?: string[] }> {
  if (!db || !caseId || !isOrgOwnerKey(key)) return {};
  const c = await getDoc(firestoreDoc(db, 'cases', caseId)).catch(() => null);
  const a = c?.exists() ? c.get('assignees') : undefined;
  return Array.isArray(a) ? { assignees: a as string[] } : {};
}
import {
  collection, addDoc, serverTimestamp, where,
  updateDoc, deleteDoc, doc as firestoreDoc, getDoc,
} from 'firebase/firestore';
import { storage, db } from '@/lib/firebase';
import { stampedFileName } from '@/lib/file-stamp';
import type { DocumentNegotiation } from '@/lib/negotiations/types';

export interface DocumentRecord {
  id: string;
  userId: string;
  caseId: string | null;
  clientId?: string | null;
  status?: 'Borrador' | 'Generado' | 'Firmado' | 'Enviado';
  name: string;
  type: string;
  size: number;
  storagePath: string;
  downloadUrl: string;
  pdfDownloadUrl?: string;
  source?: 'generated' | 'uploaded' | 'microsoft' | 'docusign';
  kind?: 'original' | 'signed' | 'certificate';
  signedFromDocumentId?: string;  // on the signed PDF filed from DocuSign (Phase 4)
  /** Handwritten signature (src/lib/signatures/manual.ts): on the original, when it was sent / returned. */
  manualSignature?: { signedDocumentId?: string; sentAt?: string; recipients?: string[]; returnedDocumentId?: string; returnedAt?: string };
  /** On the "firmado por ti" copy: the original document. */
  manualSignedFrom?: string;
  /** On a signed copy: how it was signed ('manual' = returned by the other party, uploaded by the owner). */
  signedVia?: 'manual' | 'docusign';
  /** NDA negotiation (server-written): the draft under review, or the agreed final version. */
  negotiation?: DocumentNegotiation | null;
  folderId?: string | null;     // D1: where the document lives (missing/null = root)
  externalRef?: {               // F1: set on documents imported from Microsoft
    provider: 'onedrive' | 'sharepoint';
    webUrl?: string | null;
    path?: string;
    driveId?: string;
    itemId?: string;
    eTag?: string | null;
    importedAt?: string;
    lastSyncedAt?: string;
  } | null;
  signatureRequestId?: string;
  signatureStatus?: 'pending_owner' | 'sent' | 'delivered' | 'completed' | 'declined' | 'voided' | 'expired' | 'error';
  // F0: contract summary, written by the server from contracts/{contractId}
  contractId?: string;
  contractConfirmed?: boolean;
  contractNextDate?: string | null;     // YYYY-MM-DD of the next notice / end / survival date
  contractLifecycle?: string;
  contractLegalFlag?: boolean;          // F2: an approved legal change may affect it
  contractLegalVerdict?: 'ok' | 'review' | 'outdated' | 'no_rules';  // F2: last legal check
  createdAt: unknown;
}

const PLAN_FOLDER: Record<string, string> = {
  Abogados: 'abogado',
  Estudiantes: 'estudiante',
  Autoservicio: 'autoservicio',
};

export async function saveDocumentToStorage(params: {
  userId: string;
  plan: string;
  blob: Blob;
  name: string;
  caseId?: string | null;
  /** The client the document is for (tools with a client selected): shows in the client's panel. */
  clientId?: string | null;
  source?: 'generated' | 'uploaded';
  pdfBlob?: Blob;
  /** e.g. 'Borrador' for an NDA draft sent to negotiation. */
  status?: DocumentRecord['status'];
}): Promise<DocumentRecord> {
  const { userId, plan, blob, caseId, clientId, source = 'generated', pdfBlob, status } = params;
  // Generated documents carry their creation date-time in the name, so regenerations of the same
  // document are told apart. Uploads keep the user's own file name.
  const name = source === 'generated' ? stampedFileName(params.name, new Date()) : params.name;
  if (!storage || !db) throw new Error('Firebase no disponible');

  // Owner key (phase 3): users/{uid}/{plan}/… or orgs/{orgId}/… in an Empresa space.
  const userType = PLAN_FOLDER[plan] ?? 'autoservicio';
  const subFolder = caseId ? `casos/${caseId}` : 'generacion-escritos';
  const ts = Date.now();
  const base = isOrgOwnerKey(userId) ? storageRootFor(userId) : `${storageRootFor(userId)}/${userType}`;
  const storagePath = `${base}/${subFolder}/${ts}_${name}`;
  const storageRef = ref(storage, storagePath);

  await uploadBytes(storageRef, blob, { contentType: blob.type });
  const downloadUrl = await getDownloadURL(storageRef);

  // Upload PDF version alongside if provided
  let pdfDownloadUrl: string | undefined;
  if (pdfBlob) {
    const pdfName = name.replace(/\.[^.]+$/, '.pdf');
    const pdfPath = `${base}/${subFolder}/${ts}_${pdfName}`;
    const pdfRef = ref(storage, pdfPath);
    await uploadBytes(pdfRef, pdfBlob, { contentType: 'application/pdf' });
    pdfDownloadUrl = await getDownloadURL(pdfRef);
  }

  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const firestorePayload: Record<string, unknown> = {
    ...ownerFields(userId),
    ...(await caseAssignees(userId, caseId)),
    caseId: caseId ?? null,
    name,
    type: ext,
    size: blob.size,
    storagePath,
    downloadUrl,
    source,
    createdAt: serverTimestamp(),
  };
  if (pdfDownloadUrl) firestorePayload.pdfDownloadUrl = pdfDownloadUrl;
  if (clientId) firestorePayload.clientId = clientId;
  if (status) firestorePayload.status = status;

  const docRef = await addDoc(collection(db, 'documents'), firestorePayload);

  return {
    id: docRef.id,
    userId,
    caseId: caseId ?? null,
    name,
    type: ext,
    size: blob.size,
    storagePath,
    downloadUrl,
    pdfDownloadUrl,
    ...(clientId ? { clientId } : {}),
    ...(status ? { status } : {}),
    source,
    createdAt: null,
  };
}

export async function uploadDocument(
  userId: string,
  file: File,
  caseId?: string | null,
  folderId?: string | null,
): Promise<DocumentRecord> {
  if (!storage || !db) throw new Error('Firebase no disponible');

  const ext = file.name.split('.').pop() ?? '';
  const storagePath = `${storageRootFor(userId)}/documents/${Date.now()}_${file.name}`;
  const storageRef = ref(storage, storagePath);

  await uploadBytes(storageRef, file, { contentType: file.type });
  const downloadUrl = await getDownloadURL(storageRef);

  const docRef = await addDoc(collection(db, 'documents'), {
    ...ownerFields(userId),
    ...(await caseAssignees(userId, caseId)),
    caseId: caseId ?? null,
    name: file.name,
    type: ext.toLowerCase(),
    size: file.size,
    storagePath,
    downloadUrl,
    source: 'uploaded',
    folderId: folderId ?? null,
    createdAt: serverTimestamp(),
  });

  return {
    id: docRef.id,
    userId,
    caseId: caseId ?? null,
    name: file.name,
    type: ext.toLowerCase(),
    size: file.size,
    storagePath,
    downloadUrl,
    source: 'uploaded',
    folderId: folderId ?? null,
    createdAt: { seconds: Math.floor(Date.now() / 1000) },
  };
}

function sortByCreatedAt(docs: DocumentRecord[]): DocumentRecord[] {
  return docs.sort((a, b) => {
    const aTs = (a.createdAt as { seconds?: number } | null)?.seconds ?? 0;
    const bTs = (b.createdAt as { seconds?: number } | null)?.seconds ?? 0;
    return bTs - aTs;
  });
}

export async function getUserDocuments(userId: string): Promise<DocumentRecord[]> {
  if (!db) return [];
  // No orderBy — avoids composite index requirement; sort client-side instead
  const snap = await getOwnedDocs('documents', userId);
  const docs = snap.map(d => ({ id: d.id, ...d.data() } as DocumentRecord));
  return sortByCreatedAt(docs);
}

export async function getCaseDocuments(userId: string, caseId: string): Promise<DocumentRecord[]> {
  if (!db) return [];
  const snap = await getOwnedDocs('documents', userId, [where('caseId', '==', caseId)]);
  const docs = snap.map(d => ({ id: d.id, ...d.data() } as DocumentRecord));
  return sortByCreatedAt(docs);
}

/** Live list of a case's documents: uploads that finish after the page opened appear on their own. */
export function watchCaseDocuments(userId: string, caseId: string, cb: (docs: DocumentRecord[]) => void): () => void {
  if (!db) return () => {};
  return watchOwnedDocs('documents', userId, [where('caseId', '==', caseId)], docs => cb(sortByCreatedAt(docs.map(d => ({ id: d.id, ...d.data() } as DocumentRecord)))));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function getDocumentById(docId: string): Promise<DocumentRecord | null> {
  if (!db) return null;
  const snap = await getDoc(firestoreDoc(db, 'documents', docId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as DocumentRecord;
}

export async function updateDocumentMeta(
  docId: string,
  patch: { name?: string; caseId?: string | null; clientId?: string | null; status?: string },
): Promise<void> {
  if (!db) return;
  await updateDoc(firestoreDoc(db, 'documents', docId), patch);
}

export async function deleteDocumentRecord(docId: string, storagePath: string): Promise<void> {
  if (!db) return;
  await Promise.all([
    deleteDoc(firestoreDoc(db, 'documents', docId)),
    storage ? deleteObject(ref(storage, storagePath)).catch(() => {}) : Promise.resolve(),
  ]);
}
