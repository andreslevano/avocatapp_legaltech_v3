'use client';

import type { User } from 'firebase/auth';
import { handleOutOfCredits } from '@/lib/credits/client';
import { doc, limit, onSnapshot, orderBy, type Firestore } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { watchOwnedDocs } from '@/lib/space/client';
import type { CreateSignatureInput, FocusedViewInfo, SignatureRecipient, SignatureRequest, SignatureStatus, SigningTarget } from './types';

export class SignatureClientError extends Error {
  constructor(message: string, public code: string, public requestId?: string) { super(message); }
}

async function post<T>(user: User, path: string, body: unknown, method = 'POST'): Promise<T> {
  const idToken = await user.getIdToken();
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 402) await handleOutOfCredits(res);
  const data = await res.json().catch(() => ({})) as T & { error?: string; code?: string; requestId?: string };
  if (!res.ok) throw new SignatureClientError(data.error ?? 'Error inesperado', data.code ?? 'error', data.requestId);
  return data;
}

// ── Owner signing: Focused View on desktop (5c), full-page redirect elsewhere ──

/** Desktop with a precise pointer asks for Focused View; phones/tablets keep the redirect. */
export function embedOriginForThisDevice(): string | undefined {
  if (typeof window === 'undefined' || !window.matchMedia) return undefined;
  return window.matchMedia('(min-width: 768px) and (pointer: fine)').matches ? window.location.origin : undefined;
}

export const FOCUSED_SIGNING_EVENT = 'avocat:focused-signing';
export interface FocusedSigningDetail extends FocusedViewInfo { requestId: string; url: string }

export const YOUSIGN_SIGNING_EVENT = 'avocat:yousign-signing';
export interface YousignSigningDetail { requestId: string; url: string; title: string }

/** Opens the owner's signing session: Yousign's embedded modal, DocuSign's Focused View, or DocuSign's page. */
export function openOwnerSigning(requestId: string, t: SigningTarget, title = 'Documento') {
  if (t.yousign) {
    window.dispatchEvent(new CustomEvent<YousignSigningDetail>(YOUSIGN_SIGNING_EVENT, { detail: { requestId, url: t.signingUrl, title } }));
  } else if (t.focused) {
    window.dispatchEvent(new CustomEvent<FocusedSigningDetail>(FOCUSED_SIGNING_EVENT, {
      detail: { requestId, url: t.signingUrl, ...t.focused },
    }));
  } else {
    window.location.assign(t.signingUrl);
  }
}

/** Which provider "Firmar y enviar" uses for new requests, and whether DocuSign can be chosen. */
export interface SignatureProviderInfo { provider: 'yousign' | 'docusign'; docusignAvailable: boolean; yousignAvailable?: boolean }
export async function getSignatureProvider(user: User): Promise<SignatureProviderInfo> {
  const res = await fetch('/api/signatures/provider', { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
  if (!res.ok) return { provider: 'docusign', docusignAvailable: true, yousignAvailable: false };
  return res.json();
}

export const createSignatureRequest = (user: User, input: CreateSignatureInput) =>
  post<SigningTarget & { requestId: string }>(user, '/api/signatures', { ...input, embedOrigin: embedOriginForThisDevice() });

/** `plain`: always a redirect URL (fallback when Focused View can't load). */
export const getSigningUrl = (user: User, requestId: string, opts: { plain?: boolean } = {}) =>
  post<SigningTarget>(user, `/api/signatures/${encodeURIComponent(requestId)}/signing-url`,
    { embedOrigin: opts.plain ? undefined : embedOriginForThisDevice() });

export const reportSigningReturn = (user: User, requestId: string, event: string) =>
  post<{ status: SignatureStatus; counterparty: SignatureRecipient | null; counterparties?: SignatureRecipient[]; documentId: string; provider?: 'yousign' | 'docusign' }>(
    user, `/api/signatures/${encodeURIComponent(requestId)}/return`, { event });

const rid = (id: string) => `/api/signatures/${encodeURIComponent(id)}`;

/** Manual "Actualizar estado" — the server answers from Firestore inside the 15-min window (D9). */
export const refreshSignature = (user: User, requestId: string) =>
  post<{ status: SignatureStatus; nextRefreshAt: string | null; throttled: boolean }>(user, `${rid(requestId)}/refresh`, {});

export const remindSignature = (user: User, requestId: string) =>
  post<{ ok: true; reminded?: string[] }>(user, `${rid(requestId)}/remind`, {});

export const voidSignature = (user: User, requestId: string) =>
  post<{ ok: true }>(user, `${rid(requestId)}/void`, {});

export const correctSignatureEmail = (user: User, requestId: string, email: string, recipientId?: number, name?: string) =>
  post<{ ok: true }>(user, `${rid(requestId)}/recipients`, { email, name, recipientId }, 'PATCH');

/** Live request (owner read-only by rules). */
export function watchSignatureRequest(requestId: string, cb: (r: SignatureRequest | null) => void) {
  return onSnapshot(doc(db as Firestore, 'signature_requests', requestId),
    s => cb(s.exists() ? { id: s.id, ...(s.data() as Omit<SignatureRequest, 'id'>) } : null),
    () => cb(null));
}

/** Live documentId → status for the user's latest requests (drives the /documents chips). */
export interface LiveSignature { status: SignatureStatus; requestId: string; signedDocumentId?: string }

/** `uid` = the space's owner key (uid, or 'org:{orgId}'). */
export function watchSignatureStatuses(uid: string, cb: (m: Map<string, LiveSignature>) => void) {
  return watchOwnedDocs('signature_requests', uid, [orderBy('updatedAt', 'desc'), limit(200)], docs => {
    const m = new Map<string, LiveSignature>();
    // Newest first: the first request seen for a document is its current one.
    [...docs].sort((a, b) => String(b.get('updatedAt') ?? '').localeCompare(String(a.get('updatedAt') ?? ''))).forEach(d => {
      const docId = d.get('documentId') as string;
      if (docId && !m.has(docId)) {
        m.set(docId, { status: d.get('status') as SignatureStatus, requestId: d.id, signedDocumentId: d.get('signedDocumentId') as string | undefined });
      }
    });
    cb(m);
  }, () => { /* index building / offline — chips fall back to the stored document fields */ });
}

/** Raw request changes for the in-app notifier (counterparty viewed / signed / declined). */
export function watchSignatureRequests(uid: string, cb: (rs: SignatureRequest[]) => void) {
  return watchOwnedDocs('signature_requests', uid, [orderBy('updatedAt', 'desc'), limit(50)], docs => cb(docs.map(d => ({ id: d.id, ...(d.data() as Omit<SignatureRequest, 'id'>) }))));
}

// The OAuth round-trip to DocuSign is a full-page redirect, so the sheet's context is parked in
// sessionStorage and restored when /tools/nda comes back with ?ds=connected (returnTo).
const RESUME_KEY = 'avocat.signResume';

export interface SignResumeState {
  documentId: string;
  markdown?: string;            // NDA flow only; elsewhere the saved document is used
  title: string;
  counterparty: { name: string; email: string };   // the first signer
  signers?: { name: string; email: string }[];      // 5b — access codes are not parked
  cc?: { name: string; email: string }[];
}

export function saveSignResume(s: SignResumeState) {
  try { sessionStorage.setItem(RESUME_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

export function takeSignResume(): SignResumeState | null {
  try {
    const raw = sessionStorage.getItem(RESUME_KEY);
    sessionStorage.removeItem(RESUME_KEY);
    return raw ? JSON.parse(raw) as SignResumeState : null;
  } catch { return null; }
}
