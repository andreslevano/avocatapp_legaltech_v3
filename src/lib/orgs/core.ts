// Empresa organisations — pure rules (client- and server-safe, unit-tested). docs/empresa/PLAN.md §5.
//
// Storage model (phase 3): an organisation's documents, cases, clients… live in the same collections as
// personal data, with an OWNER KEY in `userId` (or `ownerId`): `org:{orgId}`, plus `orgId` and
// `createdBy`. Personal queries (`userId == uid`) can never return org data, and a member who leaves
// keeps no access: data never mixes (scope §5) and no backfill is needed (existing docs stay personal).

import { planById, SEATS, SIGNATURE, type PricingPlanId } from '@/lib/pricing';
import { accessForUserDoc, type Access } from '@/lib/billing/access';

export type OrgRole = 'owner' | 'admin' | 'editor' | 'viewer';
export type OrgScope = 'all' | 'assigned';
export type MemberStatus = 'invited' | 'active' | 'removed';
export type OrgTier = 'EmpresaInicial' | 'EmpresaNegocio' | 'EmpresaMedida';

export const ROLES: OrgRole[] = ['owner', 'admin', 'editor', 'viewer'];
export const ROLE_LABEL: Record<OrgRole, string> = { owner: 'Propietario', admin: 'Administrador', editor: 'Editor', viewer: 'Lector' };
export const SCOPE_LABEL: Record<OrgScope, string> = { all: 'Toda la empresa', assigned: 'Solo casos asignados' };

export interface OrgLabels { clients?: string; partners?: string; providers?: string }

export interface Org {
  id: string;
  name: string;
  legalName?: string | null;
  taxId?: string | null;
  country: string;
  planTier: OrgTier;
  seatsIncluded: number;
  extraSeats: number;
  /** Tier maximum (D6); null = by contract (a Medida). */
  seatsMax: number | null;
  externalsLimit: number | null;
  signatureAllowance: number | null;
  /** a Medida: credits per month by contract. */
  monthlyCredits?: number | null;
  domains: string[];
  ownerUid: string;
  labels?: OrgLabels;
  templates?: { nda?: 'mobilityforwork' };
}

export interface Member {
  uid: string;
  role: OrgRole;
  scope: OrgScope;
  status: MemberStatus;
  email: string;
  name?: string | null;
  monthlyCreditLimit?: number | null;
}

export type Space = { kind: 'personal' } | { kind: 'org'; orgId: string };
export const PERSONAL: Space = { kind: 'personal' };

// ── Owner keys ───────────────────────────────────────────────────────────────

export const ORG_KEY_PREFIX = 'org:';
export const orgOwnerKey = (orgId: string) => `${ORG_KEY_PREFIX}${orgId}`;
export const isOrgOwnerKey = (k: unknown): boolean => typeof k === 'string' && k.startsWith(ORG_KEY_PREFIX);
export const orgIdFromKey = (k: string) => (isOrgOwnerKey(k) ? k.slice(ORG_KEY_PREFIX.length) : null);
/** The value stored in `userId` / `ownerId` for data created in this space. */
export const ownerKeyOf = (space: Space, uid: string) => (space.kind === 'org' ? orgOwnerKey(space.orgId) : uid);
export const isValidOrgId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{6,40}$/.test(id);

export function parseSpace(v: unknown): Space {
  const o = v as { kind?: string; orgId?: unknown } | null;
  return o?.kind === 'org' && isValidOrgId(o.orgId) ? { kind: 'org', orgId: o.orgId } : PERSONAL;
}
export const sameSpace = (a: Space, b: Space) => a.kind === b.kind && (a.kind === 'personal' || a.orgId === (b as { orgId: string }).orgId);

/** Fields a new record carries in this space (`userId` = owner key). */
export function spaceFields(space: Space, uid: string): { userId: string; orgId?: string; createdBy?: string } {
  return space.kind === 'org' ? { userId: orgOwnerKey(space.orgId), orgId: space.orgId, createdBy: uid } : { userId: uid };
}

// ── Permissions ──────────────────────────────────────────────────────────────

const RANK: Record<OrgRole, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };
export const isActive = (m: Pick<Member, 'status'> | null | undefined) => m?.status === 'active';
export const canRead = (m: Pick<Member, 'status'> | null | undefined) => isActive(m);
/** Generate, create and edit (owner, admin, editor). */
export const canWrite = (m: Pick<Member, 'status' | 'role'> | null | undefined) => isActive(m) && RANK[m!.role] >= RANK.editor;
/** Users and access, credit limits, proposals (owner, admin). */
export const canManage = (m: Pick<Member, 'status' | 'role'> | null | undefined) => isActive(m) && RANK[m!.role] >= RANK.admin;
export const canBill = (m: Pick<Member, 'status' | 'role'> | null | undefined) => isActive(m) && m!.role === 'owner';

export type ChangeRefusal = 'forbidden' | 'owner_protected' | 'owner_role' | 'self_demote_last_admin';

/**
 * May `actor` change `target` to `next` (role/scope/limit) or remove them (`next` = null)?
 * - Only owners and admins manage; an admin can't touch the owner or make someone owner.
 * - The owner role is never given or removed here (ownership transfer is a separate, owner-only action).
 */
export function canChangeMember(actor: Member, target: Member, next: Partial<Pick<Member, 'role' | 'scope' | 'monthlyCreditLimit'>> | null): { ok: true } | { ok: false; reason: ChangeRefusal } {
  if (!canManage(actor)) return { ok: false, reason: 'forbidden' };
  if (target.role === 'owner') return { ok: false, reason: 'owner_protected' };
  if (next?.role === 'owner') return { ok: false, reason: 'owner_role' };
  return { ok: true };
}

/** Records visible to a member: everything (scope all) or only what they're assigned to. */
export function visibleTo(m: Pick<Member, 'uid' | 'scope' | 'role' | 'status'>, rec: { assignees?: string[] | null }): boolean {
  if (!isActive(m)) return false;
  if (m.scope === 'all' || RANK[m.role] >= RANK.admin) return true;
  return Array.isArray(rec.assignees) && rec.assignees.includes(m.uid);
}

// ── Tier defaults and seats (D6) ─────────────────────────────────────────────

export const TIER_PLAN: Record<OrgTier, PricingPlanId> = {
  EmpresaInicial: 'empresa-inicial', EmpresaNegocio: 'empresa-negocio', EmpresaMedida: 'empresa-medida',
};
export const isOrgTier = (t: unknown): t is OrgTier => typeof t === 'string' && t in TIER_PLAN;

export function tierDefaults(tier: OrgTier): Pick<Org, 'seatsIncluded' | 'seatsMax' | 'externalsLimit' | 'signatureAllowance'> {
  const id = TIER_PLAN[tier];
  const plan = planById(id);
  const seat = SEATS[id];
  const ext = plan.externalsIncluded;
  const sends = SIGNATURE.monthlySends[id];
  return {
    seatsIncluded: seat?.included ?? plan.members ?? 25,
    seatsMax: seat?.max ?? null,
    externalsLimit: typeof ext === 'number' ? ext : null,
    signatureAllowance: typeof sends === 'number' ? sends : null,
  };
}

/** Seats the organisation pays for. */
export const seatLimit = (o: Pick<Org, 'seatsIncluded' | 'extraSeats'>) => Math.max(0, o.seatsIncluded) + Math.max(0, o.extraSeats);

/** Seats taken: active members + invited members + open invites (an invite reserves a seat). */
export const seatsUsed = (members: Pick<Member, 'status'>[], openInvites = 0) =>
  members.filter(m => m.status === 'active' || m.status === 'invited').length + openInvites;

export type SeatCheck = { ok: true; free: number } | { ok: false; reason: 'buy_seat' | 'tier_max'; limit: number; max: number | null };

/** Can one more member join? `buy_seat` = add an extra seat (up to the tier max); `tier_max` = Hablar con ventas. */
export function seatCheck(o: Pick<Org, 'seatsIncluded' | 'extraSeats' | 'seatsMax'>, used: number): SeatCheck {
  const limit = seatLimit(o);
  if (used < limit) return { ok: true, free: limit - used };
  if (o.seatsMax !== null && limit >= o.seatsMax) return { ok: false, reason: 'tier_max', limit, max: o.seatsMax };
  return { ok: false, reason: 'buy_seat', limit, max: o.seatsMax };
}

/** Extra seats allowed for a target member count (null = over the tier maximum). */
export function extraSeatsFor(o: Pick<Org, 'seatsIncluded' | 'seatsMax'>, members: number): number | null {
  if (o.seatsMax !== null && members > o.seatsMax) return null;
  return Math.max(0, members - o.seatsIncluded);
}

// ── Domains (D10: propose-only, never public domains) ────────────────────────

/** Consumer mail providers: never an organisation domain. */
export const PUBLIC_EMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.es', 'outlook.com', 'outlook.es', 'live.com', 'live.com.mx', 'msn.com',
  'yahoo.com', 'yahoo.es', 'yahoo.com.mx', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'protonmail.com',
  'proton.me', 'pm.me', 'gmx.com', 'gmx.es', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'tutanota.com', 'hey.com',
  'telefonica.net', 'movistar.es', 'terra.es', 'orange.es', 'vodafone.es', 'ono.com', 'wanadoo.es',
];
export const domainOf = (email: string | null | undefined) => (email ?? '').trim().toLowerCase().split('@')[1] ?? '';
export const isPublicDomain = (d: string) => PUBLIC_EMAIL_DOMAINS.includes(d.trim().toLowerCase());
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Cleans an admin-entered domain list: lowercase, no `@`, valid hostnames, no public providers, no duplicates. */
export function cleanDomains(list: unknown): { domains: string[]; rejected: string[] } {
  const raw = Array.isArray(list) ? list : [];
  const domains: string[] = [];
  const rejected: string[] = [];
  for (const x of raw) {
    const d = String(x ?? '').trim().toLowerCase().replace(/^@/, '').replace(/^www\./, '');
    if (!d) continue;
    if (!DOMAIN_RE.test(d) || isPublicDomain(d)) rejected.push(d);
    else if (!domains.includes(d)) domains.push(d);
  }
  return { domains, rejected };
}

/**
 * Organisations to propose to this login ("Únete a {Empresa}"): verified email at one of their domains,
 * not already a member (any status but removed — a removed member is never re-proposed automatically),
 * not dismissed. Always a proposal for an admin to approve, never an automatic membership.
 */
export function proposalTargets<T extends { id: string; domains: string[] }>(
  who: { email?: string | null; emailVerified?: boolean },
  orgs: T[],
  memberOf: Set<string>,
  dismissed: Set<string> = new Set(),
): T[] {
  if (!who.emailVerified) return [];
  const d = domainOf(who.email);
  if (!d || isPublicDomain(d)) return [];
  return orgs.filter(o => o.domains.includes(d) && !memberOf.has(o.id) && !dismissed.has(o.id));
}

// ── Invites ──────────────────────────────────────────────────────────────────

export const INVITE_TTL_DAYS = 14;
const DAY = 86_400_000;
export const inviteExpiry = (now: number) => now + INVITE_TTL_DAYS * DAY;

export interface InviteRecord { orgId: string; email: string; role: OrgRole; scope: OrgScope; expiresAt: number; acceptedAt?: number | null; revokedAt?: number | null }
export type InviteState = 'pending' | 'accepted' | 'revoked' | 'expired';

export function inviteState(i: Pick<InviteRecord, 'expiresAt' | 'acceptedAt' | 'revokedAt'>, now: number): InviteState {
  if (i.acceptedAt) return 'accepted';
  if (i.revokedAt) return 'revoked';
  return now >= i.expiresAt ? 'expired' : 'pending';
}

export type AcceptRefusal = 'not_found' | 'accepted' | 'revoked' | 'expired' | 'email_mismatch' | 'unverified' | 'no_seat';

/**
 * Explicit consent: the signed-in user accepts the invite for their own (verified) email. The invite
 * email must match — a link forwarded to someone else doesn't join them.
 */
export function canAccept(
  i: Pick<InviteRecord, 'email' | 'expiresAt' | 'acceptedAt' | 'revokedAt'> | null,
  who: { email?: string | null; emailVerified?: boolean },
  now: number,
): { ok: true } | { ok: false; reason: AcceptRefusal } {
  if (!i) return { ok: false, reason: 'not_found' };
  const s = inviteState(i, now);
  if (s !== 'pending') return { ok: false, reason: s };
  if ((who.email ?? '').trim().toLowerCase() !== i.email.trim().toLowerCase()) return { ok: false, reason: 'email_mismatch' };
  if (!who.emailVerified) return { ok: false, reason: 'unverified' };
  return { ok: true };
}

export const ACCEPT_MESSAGE: Record<AcceptRefusal, string> = {
  not_found: 'Esta invitación no existe.',
  accepted: 'Esta invitación ya se ha usado.',
  revoked: 'La empresa ha retirado esta invitación.',
  expired: 'Esta invitación ha caducado. Pide una nueva al administrador.',
  email_mismatch: 'La invitación es para otro email. Entra con la cuenta a la que se envió.',
  unverified: 'Verifica tu email antes de unirte a la empresa.',
  no_seat: 'La empresa no tiene plazas libres. Pide al administrador que añada una.',
};

export const isEmail = (e: unknown): e is string => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

// ── Pooled credits: per-member monthly limit ─────────────────────────────────

/** null = no limit. Returns whether this charge fits the member's limit for the period. */
export function memberLimitCheck(limit: number | null | undefined, usedThisPeriod: number, cost: number): { ok: boolean; remaining: number | null } {
  if (limit === null || limit === undefined || !(limit >= 0)) return { ok: true, remaining: null };
  const remaining = Math.max(0, limit - usedThisPeriod);
  return { ok: cost <= remaining, remaining };
}

export const cleanCreditLimit = (v: unknown): number | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? n : undefined;
};

export const labelFor = (o: Pick<Org, 'labels'> | null | undefined, k: keyof OrgLabels) =>
  o?.labels?.[k]?.trim() || ({ clients: 'Clientes', partners: 'Partners', providers: 'Proveedores' } as const)[k];

// ── Access (payment) ─────────────────────────────────────────────────────────

/** Org access follows the organisation's own billing (same rule as a personal Abogados account). */
export function orgAccessFor(o: { billing?: Record<string, unknown> | null; createdAt?: unknown } | null | undefined): Access {
  if (!o) return { allowed: false, reason: 'canceled' };
  const b = o.billing ?? null;
  return accessForUserDoc({ plan: 'Abogados', billing: b, createdAt: o.createdAt ?? null, stripe_customer_id: (b as { customerId?: string } | null)?.customerId ?? null });
}

// ── Server-side record check (Admin SDK bypasses the rules) ──────────────────

export interface SpaceView { space: Space; ownerKey: string; uid: string; member: Pick<Member, 'role' | 'scope'> | null }

/**
 * May this caller (in their active space) read / write a record owned by `userId` / `ownerId`? Same rule as
 * firestore.rules: the record must belong to the active space (personal data is never reachable from an
 * Empresa space, nor org data from the personal one); viewers don't write; scope 'assigned' needs the
 * caller in `assignees` or as the creator.
 */
export function recordAllowed(ctx: SpaceView, rec: { userId?: unknown; ownerId?: unknown; assignees?: unknown; createdBy?: unknown } | null | undefined, need: 'read' | 'write' = 'read'): boolean {
  if (!rec) return false;
  const key = (rec.userId ?? rec.ownerId) as string | undefined;
  if (key !== ctx.ownerKey) return false;
  if (ctx.space.kind === 'personal') return true;
  const m = ctx.member;
  if (!m) return false;
  if (need === 'write' && RANK[m.role] < RANK.editor) return false;
  if (m.scope === 'assigned' && RANK[m.role] < RANK.admin) {
    return (Array.isArray(rec.assignees) && (rec.assignees as string[]).includes(ctx.uid)) || rec.createdBy === ctx.uid;
  }
  return true;
}

// ── "Personas de tu dominio en Avocat" (owner/admin directory) ───────────────

export interface DirectoryAccount { uid: string; email: string; name: string | null; emailVerified: boolean; disabled?: boolean }

/**
 * Accounts an org admin may see and invite: verified email on one of the org's VERIFIED domains (set by
 * Avocat at provisioning — never a domain an org admin typed in settings), never a public provider, not
 * disabled, not already a member / invited, and not someone who declined to join. Sorted by name.
 */
export function directoryCandidates(accounts: DirectoryAccount[], verifiedDomains: string[], exclude: Set<string>, excludeEmails: Set<string> = new Set()): DirectoryAccount[] {
  const allowed = new Set(verifiedDomains.map(d => d.toLowerCase()).filter(d => d && !isPublicDomain(d)));
  return accounts
    .filter(a => a.emailVerified && !a.disabled && allowed.has(domainOf(a.email)) && !exclude.has(a.uid) && !excludeEmails.has(a.email.toLowerCase()))
    .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, 'es'));
}
