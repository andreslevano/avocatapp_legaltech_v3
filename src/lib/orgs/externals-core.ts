// Phase 4 — externals (clients, partners, providers) who review and sign what an Empresa shares with them.
// Pure, client-safe, unit tested. Externals never take a seat, never spend credits and never generate.
//
//   orgs/{orgId}/externals/{id}   server-only (rules: no client access)
//   documents.sharedWithEmails / negotiations.sharedWithEmails   server-written (rules: protected field)

import { isEmail, labelFor, type Org } from './core';

export type Relationship = 'client' | 'partner' | 'provider';
export type ExternalRole = 'viewer' | 'signer';
export type ExternalStatus = 'active' | 'removed';

export const RELATIONSHIPS: Relationship[] = ['client', 'partner', 'provider'];
export const EXTERNAL_ROLE_LABEL: Record<ExternalRole, string> = { viewer: 'Revisa', signer: 'Revisa y firma' };
const LABEL_KEY: Record<Relationship, 'clients' | 'partners' | 'providers'> = { client: 'clients', partner: 'partners', provider: 'providers' };

/** "Cliente" / "Partner" / "Proveedor" — or the org's own names (singular from its plural label). */
export function relationshipLabel(org: Pick<Org, 'labels'> | null | undefined, r: Relationship, plural = false): string {
  const p = labelFor(org, LABEL_KEY[r]);
  if (plural) return p;
  const custom = org?.labels?.[LABEL_KEY[r]]?.trim();
  if (!custom) return ({ client: 'Cliente', partner: 'Partner', provider: 'Proveedor' } as const)[r];
  // Spanish plural → singular: "Proveedores" → "Proveedor", "Pacientes" → "Paciente", "Socios" → "Socio".
  if (/[lrndzj]es$/i.test(p)) return p.slice(0, -2);
  return p.replace(/s$/i, '') || p;
}

export interface External {
  id: string; email: string; name: string | null; relationship: Relationship; role: ExternalRole;
  status: ExternalStatus; uid: string | null; clientId: string | null;
}

export function cleanExternal(input: { email?: unknown; name?: unknown; relationship?: unknown; role?: unknown; clientId?: unknown }):
  { ok: true; value: Pick<External, 'email' | 'name' | 'relationship' | 'role' | 'clientId'> } | { ok: false; error: string } {
  if (!isEmail(input.email)) return { ok: false, error: 'Escribe un email válido.' };
  const relationship = (RELATIONSHIPS.includes(input.relationship as Relationship) ? input.relationship : 'client') as Relationship;
  const role = (input.role === 'signer' ? 'signer' : 'viewer') as ExternalRole;
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 120) : null;
  const clientId = typeof input.clientId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(input.clientId) ? input.clientId : null;
  return { ok: true, value: { email: input.email.trim().toLowerCase(), name, relationship, role, clientId } };
}

/** Externals included in the plan (25 / 250 / unlimited = null). Removed ones don't count. */
export function externalsCheck(limit: number | null, active: number): { ok: true; free: number | null } | { ok: false; limit: number } {
  if (limit === null) return { ok: true, free: null };
  return active < limit ? { ok: true, free: limit - active } : { ok: false, limit };
}

/**
 * May this signed-in person see a shared record? Only through a VERIFIED email that is an active external
 * of the record's organisation and is in the record's share list (a forged share list on a personal record
 * or for an unknown email shows nothing).
 */
export function sharedVisible(
  rec: { orgId?: unknown; sharedWithEmails?: unknown } | null | undefined,
  who: { email?: string | null; emailVerified: boolean },
  activeExternalOrgs: Set<string>,
): boolean {
  if (!rec || !who.emailVerified || !who.email) return false;
  const email = who.email.toLowerCase();
  return typeof rec.orgId === 'string' && activeExternalOrgs.has(rec.orgId)
    && Array.isArray(rec.sharedWithEmails) && (rec.sharedWithEmails as string[]).includes(email);
}

/** A signature request waits for this person: they are a signer whose turn it is. */
export function awaitingSignature(r: { status?: string; recipients?: { role: string; email: string; status: string }[] }, email: string): boolean {
  if (r.status !== 'sent' && r.status !== 'delivered') return false;
  const e = email.toLowerCase();
  return (r.recipients ?? []).some(x => x.role === 'signer' && x.email.toLowerCase() === e && (x.status === 'sent' || x.status === 'delivered'));
}

/** A negotiation waits for this person: they are the other party and it's their turn. */
export const awaitingNegotiation = (n: { status?: string; turn?: string | null; counterparty?: { email?: string } }, email: string) =>
  n.status === 'en_revision' && n.turn === 'tercero' && (n.counterparty?.email ?? '').toLowerCase() === email.toLowerCase();

export const isCommentText = (t: unknown): t is string => typeof t === 'string' && t.trim().length > 0 && t.length <= 2000;
