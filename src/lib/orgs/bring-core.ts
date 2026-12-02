// "Trae tu trabajo" — a member brings personal clients, cases and documents into their Empresa.
// Pure, unit tested. Nothing moves on its own: the member chooses; the default is preselected only for the
// owner who converted their practice and for members on the company's own email domain.
//
//   copy (default)  new org records (+ file copies under orgs/{orgId}/), the personal originals stay
//   move            same ids re-owned by the org (links keep working); files copied to orgs/{orgId}/ and
//                   the personal ones deleted. Documents with a signature, contract or negotiation are
//                   copied instead (their audit trail stays in the personal space).
//
// Every brought record carries broughtFrom { uid, id, at } (audit + "already brought" for repeat runs).

import { domainOf, isOrgOwnerKey, orgOwnerKey } from './core';

export type BringMode = 'copy' | 'move';
export type BringDefault = 'all' | 'choose';
export type BringKind = 'clients' | 'cases' | 'documents';

export interface BringCase { id: string; clientId?: string | null }
export interface BringDocument { id: string; caseId?: string | null; clientId?: string | null }
export interface BringSelection { clients: string[]; cases: string[]; documents: string[]; clientCases: boolean }
export interface BringSet { clients: Set<string>; cases: Set<string>; documents: Set<string> }

/** Most records one request handles (Firestore batches + the 60 s hosting limit). The rest: run again. */
export const BRING_MAX = 300;

/** "Todo" preselected for the owner and for people on the company's domain; otherwise they pick. */
export function bringDefault(role: string, email: string | null | undefined, domains: string[]): BringDefault {
  if (role === 'owner') return 'all';
  const d = domainOf(email);
  return d && domains.map(x => x.toLowerCase()).includes(d) ? 'all' : 'choose';
}

/**
 * What a selection brings: a case brings its client and its documents; a client brings the documents
 * linked to it and — with clientCases — its cases (and their documents). Unknown ids are ignored.
 */
export function bringClosure(
  sel: BringSelection,
  data: { clients: { id: string }[]; cases: BringCase[]; documents: BringDocument[] },
): BringSet {
  const known = { clients: new Set(data.clients.map(c => c.id)), cases: new Set(data.cases.map(c => c.id)), documents: new Set(data.documents.map(d => d.id)) };
  const out: BringSet = { clients: new Set(), cases: new Set(), documents: new Set() };
  for (const id of sel.clients) if (known.clients.has(id)) out.clients.add(id);
  for (const id of sel.cases) if (known.cases.has(id)) out.cases.add(id);
  for (const id of sel.documents) if (known.documents.has(id)) out.documents.add(id);
  if (sel.clientCases) for (const c of data.cases) if (c.clientId && out.clients.has(c.clientId)) out.cases.add(c.id);
  for (const c of data.cases) if (out.cases.has(c.id) && c.clientId && known.clients.has(c.clientId)) out.clients.add(c.clientId);
  for (const d of data.documents) {
    if ((d.caseId && out.cases.has(d.caseId)) || (d.clientId && out.clients.has(d.clientId))) out.documents.add(d.id);
  }
  return out;
}

export const bringCount = (s: BringSet) => s.clients.size + s.cases.size + s.documents.size;

/** Fields that never travel: links to personal-only things and server-owned state. */
const DROP = new Set([
  'id', 'userId', 'orgId', 'createdBy', 'assignees', 'folderId', 'broughtFrom',
  // signatures / contracts / negotiations / sharing stay with the personal original
  'signatureRequestId', 'signatureStatus', 'lockedAt', 'signedFromDocumentId', 'manualSignature', 'manualSignedFrom',
  'contractId', 'contractConfirmed', 'contractNextDate', 'contractLifecycle', 'contractLegalFlag', 'contractLegalVerdict',
  'negotiation', 'sharedWithEmails', 'sharedAt', 'externalRef',
]);

/** A document whose history must stay where it is (moved → copied instead). */
export const isAnchored = (d: Record<string, unknown>) =>
  !!(d.signatureRequestId || d.contractId || d.negotiation || d.manualSignature || d.signedFromDocumentId || d.manualSignedFrom);

/**
 * The org version of a personal record. `ids` maps personal ids to their org ids (same id when moved,
 * new id when copied); links to anything not brought become null.
 */
export function orgRecord(
  kind: BringKind, rec: Record<string, unknown>,
  ctx: { orgId: string; uid: string; sourceId: string; at: number; ids: { clients: Map<string, string>; cases: Map<string, string> } },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) if (!DROP.has(k)) out[k] = v;
  out.userId = orgOwnerKey(ctx.orgId);
  out.orgId = ctx.orgId;
  out.createdBy = ctx.uid;
  out.broughtFrom = { uid: ctx.uid, id: ctx.sourceId, at: ctx.at };
  if ('clientId' in rec) out.clientId = typeof rec.clientId === 'string' ? ctx.ids.clients.get(rec.clientId) ?? null : null;
  if (kind === 'documents') {
    out.caseId = typeof rec.caseId === 'string' ? ctx.ids.cases.get(rec.caseId) ?? null : null;
    out.folderId = null;
  }
  return out;
}

/** Storage path of the org copy: next to the org's own files (case documents under casos/{caseId}). */
export function orgStoragePath(orgId: string, oldPath: string, caseId: string | null, ts: number): string {
  const base = (oldPath.split('/').pop() || 'documento').replace(/^\d{10,}_/, '');
  return `orgs/${orgId}/${caseId ? `casos/${caseId}` : 'documents'}/${ts}_${base}`;
}

/** The object path inside a Firebase download URL (…/o/{encoded path}?alt=media…), or null. */
export function pathFromDownloadUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const m = /\/o\/([^?#]+)/.exec(url);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

/** Only the caller's own personal records travel (never another user's, never org records). */
export const isPersonalOf = (rec: Record<string, unknown> | undefined, uid: string) =>
  !!rec && rec.userId === uid && !('orgId' in rec && rec.orgId) && !isOrgOwnerKey(rec.userId);

/** Personal files only: users/{uid}/… */
export const isOwnFile = (path: string | null, uid: string) => !!path && path.startsWith(`users/${uid}/`);

/**
 * Splits a big selection into requests of at most `max` records each (a client travels with its cases
 * and documents, a case with its documents). Items already in the company (`skip`) don't count.
 */
export function bringRounds(
  sel: BringSelection,
  data: { clients: { id: string }[]; cases: BringCase[]; documents: BringDocument[] },
  skip: BringSet = { clients: new Set(), cases: new Set(), documents: new Set() },
  max = BRING_MAX,
): BringSelection[] {
  const units: BringSelection[] = [
    ...sel.clients.map(id => ({ clients: [id], cases: [], documents: [], clientCases: sel.clientCases })),
    ...sel.cases.map(id => ({ clients: [], cases: [id], documents: [], clientCases: false })),
    ...sel.documents.map(id => ({ clients: [], cases: [], documents: [id], clientCases: false })),
  ];
  const size = (s: BringSelection) => {
    const c = bringClosure(s, data);
    for (const k of ['clients', 'cases', 'documents'] as const) for (const id of skip[k]) c[k].delete(id);
    return bringCount(c);
  };
  const rounds: BringSelection[] = [];
  let cur: BringSelection | null = null;
  for (const u of units) {
    const next: BringSelection = cur
      ? { clients: [...cur.clients, ...u.clients], cases: [...cur.cases, ...u.cases], documents: [...cur.documents, ...u.documents], clientCases: sel.clientCases }
      : u;
    if (cur && size(next) > max) { rounds.push(cur); cur = u; } else cur = next;
  }
  if (cur && size(cur) > 0) rounds.push(cur);
  return rounds;
}
