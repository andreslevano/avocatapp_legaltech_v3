import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  serverTimestamp,
  type Timestamp,
  Timestamp as TimestampValue,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import type { DataRequestStatus, DocId } from '@/lib/data-requests/catalog';
import { getOwnedDocs, ownerFields } from '@/lib/space/client';
import { isOrgOwnerKey, orgIdFromKey } from '@/lib/orgs/core';

// Owner keys (phase 3): every `userId` argument below is the space's owner key — the uid in the personal
// space, 'org:{orgId}' in an Empresa (useSpace().ownerKey). Org records also carry orgId + createdBy.

// ── Types ──────────────────────────────────────────────────────────

export type CaseType =
  | 'civil'
  | 'laboral'
  | 'contractual'
  | 'familia'
  | 'penal'
  | 'sucesoral'
  | 'otro';

export type CaseStatus = 'active' | 'urgent' | 'closed' | 'archived';

export interface DocumentRef {
  name: string;
  type: string;     // file extension: 'pdf', 'txt', 'docx'
  size: number;     // bytes
  strategy: string; // 'text-pdf' | 'ocr' | 'txt' | 'docx' | 'unsupported'
}

export interface CaseAssessment {
  resumen: string;
  partes: string[];
  riesgos: string[];
  puntosClave: string[];
  fechasClave: string[];
  /** Next steps proposed by the intake analysis (src/lib/cases/next-steps.ts). */
  proximosPasos?: import('@/lib/cases/next-steps').NextStep[];
}

export interface CaseComment {
  text: string;
  createdAt: Timestamp;
}

export interface CaseDoc {
  id: string;
  /** Owner key: uid, or 'org:{orgId}'. */
  userId: string;
  orgId?: string;
  createdBy?: string;
  /** Org cases: members assigned (scope 'assigned'); server-written. */
  assignees?: string[];
  title: string;
  type: CaseType;
  status: CaseStatus;
  ref: string;
  client: string;
  clientId?: string;              // linked client doc id
  deadline: Timestamp | null;
  documents: string[];
  documentRefs?: DocumentRef[];   // metadata of uploaded files
  assessment?: CaseAssessment;    // AI analysis from intake
  comments?: CaseComment[];       // user timestamped comments
  notes: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface ClientDoc {
  id: string;
  userId: string;
  orgId?: string;
  name: string;
  email: string;
  phone?: string;
  activeCases: number;
  lastCaseDate: Timestamp;
  status: 'active' | 'inactive';
  // Legal info for document generation
  company?: string;
  idType?: string;
  idNumber?: string;
  address?: string;
  representativeCapacity?: string;
  // "Solicitar datos al cliente" (src/lib/data-requests): optional, older clients don't have them.
  personType?: 'persona' | 'sociedad';
  nationality?: string;
  companyTaxId?: string;          // NIF of the company (sociedad)
  companyAddress?: string;        // domicilio social
  powers?: string;                // escritura de poder o cargo inscrito
  dataRequest?: ClientDataRequestSummary;
}

/** clients/{id}.dataRequest — summary of the latest data request (written by the server). */
export interface ClientDataRequestSummary {
  id: string;
  status: DataRequestStatus;
  documents?: DocId[];
  expiresAt?: string;
  updatedAt: string;
}

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: { name: string; result: string }[];
  timestamp: Timestamp;
}

export interface ConversationDoc {
  id: string;
  userId: string;
  caseId: string | null;
  messages: ConversationMessage[];
  /** Agent v2 history (users/{uid}/conversations): can be continued. Legacy ones are read-only. */
  resumable?: boolean;
  title?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// ── Helpers ────────────────────────────────────────────────────────

function tsSeconds(ts: unknown): number {
  if (ts && typeof ts === 'object' && 'seconds' in ts) {
    return (ts as Timestamp).seconds;
  }
  return 0;
}

// ── Cases ──────────────────────────────────────────────────────────

export async function getCases(userId: string): Promise<CaseDoc[]> {
  if (!db) return [];
  const snap = await getOwnedDocs('cases', userId);
  const docs = snap.map(d => ({ id: d.id, ...d.data() } as CaseDoc));
  return docs.sort((a, b) => tsSeconds(b.updatedAt) - tsSeconds(a.updatedAt));
}

export async function getCase(caseId: string): Promise<CaseDoc | null> {
  if (!db) return null;
  const snap = await getDoc(doc(db, 'cases', caseId));
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as CaseDoc) : null;
}

export async function createCase(
  userId: string,
  data: Pick<CaseDoc, 'title' | 'type' | 'status' | 'ref' | 'client' | 'notes'> & {
    deadline?: Timestamp | null;
    clientId?: string | null;
    assessment?: CaseAssessment;
    documentRefs?: DocumentRef[];
  }
): Promise<string> {
  if (!db) throw new Error('Firestore not available');
  const { assessment, documentRefs, clientId, ...rest } = data;
  const payload: Record<string, unknown> = {
    ...rest,
    ...ownerFields(userId),
    documents: [],
    deadline: data.deadline ?? null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (assessment)    payload.assessment    = assessment;
  if (clientId)      payload.clientId      = clientId;
  if (documentRefs?.length) payload.documentRefs = documentRefs;
  const firestoreRef = await addDoc(collection(db, 'cases'), payload);
  return firestoreRef.id;
}

export async function updateCase(
  caseId: string,
  data: Partial<Omit<CaseDoc, 'id' | 'userId' | 'createdAt'>>
): Promise<void> {
  if (!db) throw new Error('Firestore not available');
  await updateDoc(doc(db, 'cases', caseId), {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

export async function addCaseComment(caseId: string, text: string): Promise<void> {
  if (!db) throw new Error('Firestore not available');
  const snap = await getDoc(doc(db, 'cases', caseId));
  const existing: CaseComment[] = (snap.data()?.comments as CaseComment[]) ?? [];
  // Firestore rejects serverTimestamp() inside arrays: the comment carries the client's time.
  const newComment: CaseComment = { text, createdAt: TimestampValue.now() };
  await updateDoc(doc(db, 'cases', caseId), {
    comments: [...existing, newComment],
    updatedAt: serverTimestamp(),
  });
}

export async function deleteCase(caseId: string): Promise<void> {
  if (!db) throw new Error('Firestore not available');
  await deleteDoc(doc(db, 'cases', caseId));
}

// ── Clients ────────────────────────────────────────────────────────

export async function getClients(userId: string): Promise<ClientDoc[]> {
  if (!db) return [];
  const snap = await getOwnedDocs('clients', userId);
  const docs = snap.map(d => ({ id: d.id, ...d.data() } as ClientDoc));
  return docs.sort((a, b) => tsSeconds(b.lastCaseDate) - tsSeconds(a.lastCaseDate));
}

/** New client from a case (same fields as Clientes › Nuevo cliente). Returns the created client. */
export async function createClientDoc(
  userId: string,
  data: { name: string; email?: string; personType?: 'persona' | 'sociedad'; company?: string; companyTaxId?: string;
          idNumber?: string; idType?: string; address?: string; companyAddress?: string },
): Promise<ClientDoc> {
  if (!db) throw new Error('Firestore not available');
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => typeof v === 'string' ? v.trim() !== '' : v !== undefined)
    .map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
  const payload = { email: '', ...clean, name: data.name.trim() };
  const ref = await addDoc(collection(db, 'clients'), {
    ...ownerFields(userId), ...payload, activeCases: 0, lastCaseDate: serverTimestamp(), status: 'active', createdAt: serverTimestamp(),
  });
  return { id: ref.id, userId, ...payload, activeCases: 0, lastCaseDate: null as unknown as Timestamp, status: 'active' } as ClientDoc;
}

// ── Conversations ──────────────────────────────────────────────────

export async function getConversations(
  userId: string,
  caseId?: string
): Promise<ConversationDoc[]> {
  if (!db) return [];
  // Empresa space: the agent stores org chats in orgs/{orgId}/conversations (the author reads theirs).
  if (isOrgOwnerKey(userId)) {
    const uid = ownerFields(userId).createdBy!;
    const base = collection(db, 'orgs', orgIdFromKey(userId)!, 'conversations');
    const snap = await getDocs(caseId ? query(base, where('userId', '==', uid), where('caseId', '==', caseId)) : query(base, where('userId', '==', uid))).catch(() => null);
    return (snap?.docs ?? []).map(d => ({ id: d.id, ...d.data(), resumable: true } as ConversationDoc))
      .filter(c => (c.messages?.length ?? 0) > 0)
      .sort((a, b) => tsSeconds(b.updatedAt) - tsSeconds(a.updatedAt));
  }
  // The agent (/api/agent-v2) stores history in users/{uid}/conversations; older records live in
  // the top-level `conversations` collection. Read both; skip empty ones (a failed first turn).
  const legacy = caseId
    ? [where('userId', '==', userId), where('caseId', '==', caseId)]
    : [where('userId', '==', userId)];
  const [current, old] = await Promise.all([
    getDocs(caseId
      ? query(collection(db, 'users', userId, 'conversations'), where('caseId', '==', caseId))
      : collection(db, 'users', userId, 'conversations')).catch(() => null),
    getDocs(query(collection(db, 'conversations'), ...legacy)).catch(() => null),
  ]);
  const docs = [
    ...(current?.docs ?? []).map(d => ({ id: d.id, userId, ...d.data(), resumable: true } as ConversationDoc)),
    ...(old?.docs ?? []).map(d => ({ id: d.id, ...d.data() } as ConversationDoc)),
  ].filter(c => (c.messages?.length ?? 0) > 0);
  return docs.sort((a, b) => tsSeconds(b.updatedAt) - tsSeconds(a.updatedAt));
}

// ── User ───────────────────────────────────────────────────────────

export async function getUserDoc(uid: string) {
  if (!db) return null;
  const snap = await getDoc(doc(db, 'users', uid));
  return snap.exists() ? snap.data() : null;
}
