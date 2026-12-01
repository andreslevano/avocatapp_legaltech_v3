// Empresa organisations — server (Admin SDK). Every write to orgs, members, invites, proposals and to
// users.{orgIds, activeSpace} goes through here (rules: server-only). docs/empresa/PLAN.md §5.
//
//   orgs/{orgId}                     the organisation (+ billing, like users.billing)
//   orgs/{orgId}/members/{uid}       membership: role, scope, status, monthlyCreditLimit
//   org_invites/{tokenHash}          email invites (raw token only in the email / once in the response)
//   org_proposals/{orgId}_{uid}      "Únete a {Empresa}" requests from a domain match (admin approves)
//   users/{uid}.orgIds               active memberships (mirror, for the space switcher and rules)
//   users/{uid}.activeSpace          { kind: 'personal' } | { kind: 'org', orgId }

import { NextResponse } from 'next/server';
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { authAdmin, db } from '@/lib/firebase-admin';
import { emailConfigured, sendEmail } from '@/lib/email';
import { hashToken, isTokenShape, newToken } from '@/lib/data-requests/token';
import {
  ACCEPT_MESSAGE, canAccept, directoryCandidates, recordAllowed, canChangeMember, canManage, cleanCreditLimit, cleanDomains, domainOf, INVITE_TTL_DAYS, inviteExpiry, inviteState,
  isEmail, isOrgTier, isPublicDomain, isValidOrgId, orgOwnerKey, parseSpace, PERSONAL, proposalTargets, ROLES, seatCheck,
  seatsUsed, tierDefaults, TIER_PLAN, type Member, type Org, type OrgLabels, type OrgRole, type OrgScope, type OrgTier, type Space,
} from './core';
import { inviteEmail, joinRequestEmail } from './emails';

export class OrgError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400, readonly extra: Record<string, unknown> = {}) { super(message); }
}
export function orgErrorResponse(err: unknown): NextResponse {
  if (err instanceof OrgError) return NextResponse.json({ error: err.message, code: err.code, ...err.extra }, { status: err.status });
  console.error('[orgs]', (err as Error)?.message ?? err);
  return NextResponse.json({ error: 'No se pudo completar la acción.', code: 'error' }, { status: 500 });
}

const orgs = () => db().collection('orgs');
const members = (orgId: string) => orgs().doc(orgId).collection('members');
const invites = () => db().collection('org_invites');
const proposals = () => db().collection('org_proposals');
const users = () => db().collection('users');
const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL ?? 'https://avocatapp.com').replace(/\/+$/, '');
export const inviteLink = (token: string) => `${appUrl()}/empresa/invitacion/${token}`;
const DAY = 86_400_000;

const toMs = (v: unknown): number | null => {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const o = v as { toMillis?: () => number };
  return typeof o.toMillis === 'function' ? o.toMillis() : null;
};

export function orgFrom(id: string, d: FirebaseFirestore.DocumentData): Org & { billing?: Record<string, unknown> | null; createdAt?: unknown } {
  return {
    id, name: String(d.name ?? ''), legalName: d.legalName ?? null, taxId: d.taxId ?? null, country: String(d.country ?? 'ES'),
    planTier: d.planTier, seatsIncluded: Number(d.seatsIncluded) || 0, extraSeats: Number(d.extraSeats) || 0,
    seatsMax: typeof d.seatsMax === 'number' ? d.seatsMax : null, externalsLimit: typeof d.externalsLimit === 'number' ? d.externalsLimit : null,
    signatureAllowance: typeof d.signatureAllowance === 'number' ? d.signatureAllowance : null,
    monthlyCredits: typeof d.monthlyCredits === 'number' ? d.monthlyCredits : null,
    domains: Array.isArray(d.domains) ? d.domains : [], ownerUid: String(d.ownerUid ?? ''), labels: d.labels ?? {},
    templates: d.templates ?? {}, billing: d.billing ?? null, createdAt: d.createdAt ?? null,
  };
}
export function memberFrom(uid: string, d: FirebaseFirestore.DocumentData): Member & { joinedAt: number | null } {
  return {
    uid, role: ROLES.includes(d.role) ? d.role : 'viewer', scope: d.scope === 'assigned' ? 'assigned' : 'all',
    status: d.status === 'active' || d.status === 'invited' ? d.status : 'removed', email: String(d.email ?? ''), name: d.name ?? null,
    monthlyCreditLimit: typeof d.monthlyCreditLimit === 'number' ? d.monthlyCreditLimit : null, joinedAt: toMs(d.joinedAt),
  };
}

export async function getOrg(orgId: string) {
  if (!isValidOrgId(orgId)) return null;
  const s = await orgs().doc(orgId).get();
  return s.exists ? orgFrom(s.id, s.data()!) : null;
}
export async function getMember(orgId: string, uid: string) {
  if (!isValidOrgId(orgId)) return null;
  const s = await members(orgId).doc(uid).get();
  return s.exists ? memberFrom(uid, s.data()!) : null;
}


// ── The active space ─────────────────────────────────────────────────────────

export interface SpaceCtx {
  space: Space;
  /** Value of `userId` / `ownerId` for this space's data. */
  ownerKey: string;
  uid: string;
  org: ReturnType<typeof orgFrom> | null;
  member: ReturnType<typeof memberFrom> | null;
}

/**
 * The caller's active space, verified: an org space needs an active membership (otherwise personal —
 * a removed member is never served org data, whatever their user doc says).
 */
export async function resolveSpace(uid: string, userDoc?: FirebaseFirestore.DocumentData | null): Promise<SpaceCtx> {
  const u = userDoc ?? (await users().doc(uid).get()).data() ?? {};
  const want = parseSpace(u.activeSpace);
  if (want.kind === 'org') {
    const [orgSnap, memSnap] = await Promise.all([orgs().doc(want.orgId).get(), members(want.orgId).doc(uid).get()]);
    const member = memSnap.exists ? memberFrom(uid, memSnap.data()!) : null;
    if (orgSnap.exists && member?.status === 'active') {
      return { space: want, ownerKey: orgOwnerKey(want.orgId), uid, org: orgFrom(orgSnap.id, orgSnap.data()!), member };
    }
  }
  return { space: PERSONAL, ownerKey: uid, uid, org: null, member: null };
}

/** May this space's caller read / write a record (`userId` or `ownerId` field)? See recordAllowed (core). */
export function ownsRecord(ctx: SpaceCtx, rec: { userId?: unknown; ownerId?: unknown; assignees?: unknown; createdBy?: unknown } | null | undefined, need: 'read' | 'write' = 'read'): boolean {
  return recordAllowed(ctx, rec, need);
}

export async function setActiveSpace(uid: string, want: Space): Promise<Space> {
  if (want.kind === 'org') {
    const m = await getMember(want.orgId, uid);
    if (m?.status !== 'active') throw new OrgError('not_member', 'No formas parte de esta empresa.', 403);
  }
  await users().doc(uid).set({ activeSpace: want, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return want;
}

/** The caller's organisations (switcher). */
export async function myOrgs(uid: string) {
  const u = (await users().doc(uid).get()).data() ?? {};
  const ids = (Array.isArray(u.orgIds) ? u.orgIds : []).filter(isValidOrgId).slice(0, 30) as string[];
  const rows = await Promise.all(ids.map(async id => {
    const [o, m] = await Promise.all([orgs().doc(id).get(), members(id).doc(uid).get()]);
    if (!o.exists || !m.exists) return null;
    const mem = memberFrom(uid, m.data()!);
    if (mem.status !== 'active') return null;
    const org = orgFrom(o.id, o.data()!);
    return { id, name: org.name, planTier: org.planTier, role: mem.role, scope: mem.scope, labels: org.labels ?? {} };
  }));
  return { orgs: rows.filter(Boolean) as NonNullable<typeof rows[number]>[], activeSpace: parseSpace(u.activeSpace) };
}

// ── Management guard ─────────────────────────────────────────────────────────

/** The caller's membership with a management role (owner/admin), or a 403. */
export async function requireManager(orgId: string, uid: string) {
  const [org, me] = await Promise.all([getOrg(orgId), getMember(orgId, uid)]);
  if (!org || !me || !canManage(me)) throw new OrgError('forbidden', 'Solo los administradores de la empresa pueden hacer esto.', 403);
  return { org, me };
}

async function openInvites(orgId: string, now = Date.now()) {
  const s = await invites().where('orgId', '==', orgId).where('acceptedAt', '==', null).where('revokedAt', '==', null).get();
  return s.docs.filter(d => (Number(d.get('expiresAt')) || 0) > now);
}

/** Seats used = active members + open invites. */
export async function seatUsage(orgId: string) {
  const [mem, inv] = await Promise.all([members(orgId).where('status', 'in', ['active', 'invited']).get(), openInvites(orgId)]);
  return seatsUsed(mem.docs.map(d => ({ status: d.get('status') })), inv.length);
}

function seatError(org: Org, used: number) {
  const c = seatCheck(org, used);
  if (c.ok) return null;
  return c.reason === 'tier_max'
    ? new OrgError('tier_max', 'Has llegado al máximo de usuarios de tu plan. Habla con ventas para ampliarlo.', 409, { limit: c.limit, max: c.max })
    : new OrgError('no_seat', 'No quedan plazas libres. Añade un usuario extra a tu plan para invitar a más personas.', 409, { limit: c.limit, max: c.max });
}

// ── Members ──────────────────────────────────────────────────────────────────

export async function listMembers(orgId: string) {
  const s = await members(orgId).get();
  return s.docs.map(d => memberFrom(d.id, d.data())).filter(m => m.status !== 'removed');
}

function addMembershipTx(tx: Transaction, orgId: string, uid: string, data: { role: OrgRole; scope: OrgScope; email: string; name?: string | null; invitedBy?: string | null; via: string }) {
  tx.set(members(orgId).doc(uid), {
    role: data.role, scope: data.scope, status: 'active', email: data.email.toLowerCase(), name: data.name ?? null,
    monthlyCreditLimit: null, invitedBy: data.invitedBy ?? null, via: data.via,
    joinedAt: FieldValue.serverTimestamp(), removedAt: null, updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  tx.set(users().doc(uid), { orgIds: FieldValue.arrayUnion(orgId), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

export async function updateMember(orgId: string, actorUid: string, targetUid: string, patch: { role?: unknown; scope?: unknown; monthlyCreditLimit?: unknown }) {
  const { me } = await requireManager(orgId, actorUid);
  const target = await getMember(orgId, targetUid);
  if (!target || target.status === 'removed') throw new OrgError('not_found', 'Ese usuario no forma parte de la empresa.', 404);
  const next: Partial<Pick<Member, 'role' | 'scope' | 'monthlyCreditLimit'>> = {};
  if (patch.role !== undefined) {
    if (!ROLES.includes(patch.role as OrgRole)) throw new OrgError('invalid', 'Rol no válido.');
    next.role = patch.role as OrgRole;
  }
  if (patch.scope !== undefined) {
    if (patch.scope !== 'all' && patch.scope !== 'assigned') throw new OrgError('invalid', 'Alcance no válido.');
    next.scope = patch.scope;
  }
  const limit = cleanCreditLimit(patch.monthlyCreditLimit);
  if (patch.monthlyCreditLimit !== undefined && limit === undefined) throw new OrgError('invalid', 'Límite de créditos no válido.');
  if (limit !== undefined) next.monthlyCreditLimit = limit;
  // A limit on yourself (or on the owner) is allowed; changing the owner's role isn't.
  const touchesRole = next.role !== undefined || next.scope !== undefined;
  if (touchesRole) {
    const c = canChangeMember(me, target, next);
    if (!c.ok) throw new OrgError(c.reason, c.reason === 'owner_protected' ? 'No se puede cambiar el rol del propietario.' : 'No tienes permiso para este cambio.', 403);
  }
  await members(orgId).doc(targetUid).set({ ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: actorUid }, { merge: true });
  return { ...target, ...next };
}

export async function removeMember(orgId: string, actorUid: string, targetUid: string) {
  const self = actorUid === targetUid;
  const target = await getMember(orgId, targetUid);
  if (!target || target.status === 'removed') throw new OrgError('not_found', 'Ese usuario no forma parte de la empresa.', 404);
  if (target.role === 'owner') throw new OrgError('owner_protected', 'El propietario no puede salir de la empresa ni ser eliminado.', 403);
  if (!self) {
    const { me } = await requireManager(orgId, actorUid);
    const c = canChangeMember(me, target, null);
    if (!c.ok) throw new OrgError(c.reason, 'No tienes permiso para este cambio.', 403);
  }
  await db().runTransaction(async tx => {
    const u = await tx.get(users().doc(targetUid));
    tx.set(members(orgId).doc(targetUid), { status: 'removed', removedAt: FieldValue.serverTimestamp(), removedBy: actorUid, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    const back = parseSpace(u.get('activeSpace'));
    tx.set(users().doc(targetUid), {
      orgIds: FieldValue.arrayRemove(orgId),
      ...(back.kind === 'org' && back.orgId === orgId ? { activeSpace: PERSONAL } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

// ── Invites ──────────────────────────────────────────────────────────────────

export async function createInvite(orgId: string, actor: { uid: string; email?: string | null }, input: { email: unknown; role?: unknown; scope?: unknown }) {
  const { org, me } = await requireManager(orgId, actor.uid);
  if (!isEmail(input.email)) throw new OrgError('invalid_email', 'Escribe un email válido.');
  const email = input.email.trim().toLowerCase();
  const role = (input.role ?? 'editor') as OrgRole;
  if (!ROLES.includes(role) || role === 'owner') throw new OrgError('invalid', 'Rol no válido.');
  if (role === 'admin' && me.role !== 'owner' && me.role !== 'admin') throw new OrgError('forbidden', 'No tienes permiso para este cambio.', 403);
  const scope = (input.scope === 'assigned' ? 'assigned' : 'all') as OrgScope;

  const existing = (await members(orgId).where('email', '==', email).get()).docs.map(d => memberFrom(d.id, d.data()));
  if (existing.some(m => m.status === 'active')) throw new OrgError('already_member', 'Esa persona ya forma parte de la empresa.', 409);

  // A new invite to the same email replaces the previous one (doesn't take a second seat).
  const previous = (await invites().where('orgId', '==', orgId).where('email', '==', email).where('acceptedAt', '==', null).where('revokedAt', '==', null).get()).docs;
  const used = (await seatUsage(orgId)) - previous.filter(d => (Number(d.get('expiresAt')) || 0) > Date.now()).length;
  const err = seatError(org, used);
  if (err) throw err;

  const { token, tokenHash } = newToken();
  const now = Date.now();
  const batch = db().batch();
  for (const d of previous) batch.update(d.ref, { revokedAt: now, revokedBy: actor.uid, revokedReason: 'replaced' });
  batch.set(invites().doc(tokenHash), {
    orgId, email, role, scope, invitedBy: actor.uid, expiresAt: inviteExpiry(now), createdAt: FieldValue.serverTimestamp(), acceptedAt: null, revokedAt: null,
  });
  await batch.commit();

  const link = inviteLink(token);
  let emailed = false;
  if (emailConfigured()) {
    const inviter = (await users().doc(actor.uid).get()).data() ?? {};
    const msg = inviteEmail({ inviterName: String(inviter.name || actor.email || 'Tu equipo'), orgName: org.name, role, link, days: INVITE_TTL_DAYS });
    emailed = await sendEmail(email, { ...msg, ...(actor.email ? { replyTo: actor.email } : {}) }).then(() => true, e => { console.warn('[orgs] invite email', (e as Error).message); return false; });
  }
  return { id: tokenHash, email, role, scope, expiresAt: inviteExpiry(now), link, emailed };
}

export async function listInvites(orgId: string, actorUid: string) {
  await requireManager(orgId, actorUid);
  const now = Date.now();
  return (await openInvites(orgId, now)).map(d => ({ id: d.id, email: d.get('email'), role: d.get('role'), scope: d.get('scope'), expiresAt: Number(d.get('expiresAt')) }));
}

export async function revokeInvite(orgId: string, actorUid: string, inviteId: string) {
  await requireManager(orgId, actorUid);
  if (!/^[a-f0-9]{64}$/.test(inviteId)) throw new OrgError('not_found', 'Invitación no encontrada.', 404);
  const ref = invites().doc(inviteId);
  const s = await ref.get();
  if (!s.exists || s.get('orgId') !== orgId) throw new OrgError('not_found', 'Invitación no encontrada.', 404);
  await ref.update({ revokedAt: Date.now(), revokedBy: actorUid });
}

/** What the invite page shows before the person accepts (no membership change). */
export async function peekInvite(token: string) {
  if (!isTokenShape(token)) return null;
  const s = await invites().doc(hashToken(token)).get();
  if (!s.exists) return null;
  const org = await getOrg(String(s.get('orgId')));
  if (!org) return null;
  const state = inviteState({ expiresAt: Number(s.get('expiresAt')), acceptedAt: s.get('acceptedAt'), revokedAt: s.get('revokedAt') }, Date.now());
  return { orgName: org.name, role: s.get('role') as OrgRole, email: String(s.get('email')), state };
}

/** The signed-in invitee accepts (explicit consent). Their personal space is untouched. */
export async function acceptInvite(token: string, who: { uid: string; email?: string | null; emailVerified: boolean; name?: string | null }) {
  if (!isTokenShape(token)) throw new OrgError('not_found', 'Esta invitación no existe.', 404);
  const ref = invites().doc(hashToken(token));
  return db().runTransaction(async tx => {
    const inv = await tx.get(ref);
    const data = inv.exists ? inv.data()! : null;
    const check = canAccept(data ? { email: data.email, expiresAt: Number(data.expiresAt), acceptedAt: data.acceptedAt, revokedAt: data.revokedAt } : null, who, Date.now());
    if (!check.ok) throw new OrgError(check.reason, ACCEPT_MESSAGE[check.reason], check.reason === 'not_found' ? 404 : 409);
    const orgId = String(data!.orgId);
    const [orgSnap, memSnap] = await Promise.all([tx.get(orgs().doc(orgId)), tx.get(members(orgId).doc(who.uid))]);
    if (!orgSnap.exists) throw new OrgError('not_found', 'Esta invitación no existe.', 404);
    if (memSnap.exists && memSnap.get('status') === 'active') {
      tx.update(ref, { acceptedAt: Date.now(), acceptedBy: who.uid });
      return { orgId, orgName: String(orgSnap.get('name')), already: true };
    }
    // The invite already holds its seat (counted as open invite) — no new seat check here.
    addMembershipTx(tx, orgId, who.uid, { role: data!.role, scope: data!.scope, email: who.email ?? data!.email, name: who.name ?? null, invitedBy: data!.invitedBy, via: 'invite' });
    tx.update(ref, { acceptedAt: Date.now(), acceptedBy: who.uid });
    return { orgId, orgName: String(orgSnap.get('name')), already: false };
  });
}

// ── Domain proposals (D10: propose-only; the admin approves) ─────────────────

/** Organisations whose domain matches the caller's verified email, with the caller's request state. */
/**
 * Organisations whose domain matches the caller's email. Unverified emails see the match too (sign-up
 * shows "verify your email to join"), but only a verified email can ask to join (answerProposal).
 */
export async function proposalsFor(who: { uid: string; email?: string | null; emailVerified: boolean }) {
  const d = domainOf(who.email);
  if (!d || isPublicDomain(d)) return [];
  const [match, mine, u] = await Promise.all([
    orgs().where('domains', 'array-contains', d).limit(5).get(),
    proposals().where('uid', '==', who.uid).get(),
    users().doc(who.uid).get(),
  ]);
  const orgIds = new Set<string>((u.get('orgIds') as string[] | undefined) ?? []);
  // Former members (removed) aren't proposed again.
  const removed = new Set<string>();
  await Promise.all(match.docs.map(async o => { const m = await members(o.id).doc(who.uid).get(); if (m.exists) removed.add(o.id); }));
  const byOrg = new Map(mine.docs.map(p => [String(p.get('orgId')), String(p.get('status'))]));
  const dismissed = new Set([...byOrg].filter(([, s]) => s === 'dismissed' || s === 'declined').map(([k]) => k));
  const targets = proposalTargets({ ...who, emailVerified: true }, match.docs.map(o => ({ id: o.id, domains: (o.get('domains') as string[]) ?? [], name: String(o.get('name')) })), new Set([...orgIds, ...removed]), dismissed);
  return targets.map(t => ({ orgId: t.id, orgName: t.name, requested: byOrg.get(t.id) === 'pending', needsVerification: !who.emailVerified }));
}

/** The user asks to join (or says "no, gracias"). Never creates a membership by itself. */
export async function answerProposal(who: { uid: string; email?: string | null; emailVerified: boolean; name?: string | null }, orgId: string, action: 'request' | 'dismiss') {
  const eligible = (await proposalsFor(who)).find(p => p.orgId === orgId);
  if (!eligible) throw new OrgError('not_eligible', 'No puedes unirte a esta empresa con tu email.', 403);
  if (action === 'request' && !who.emailVerified) throw new OrgError('unverified', 'Verifica tu email antes de pedir unirte a la empresa.', 403);
  const ref = proposals().doc(`${orgId}_${who.uid}`);
  await ref.set({
    orgId, uid: who.uid, email: (who.email ?? '').toLowerCase(), name: who.name ?? null,
    status: action === 'request' ? 'pending' : 'dismissed', updatedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  if (action === 'request' && emailConfigured()) {
    const org = await getOrg(orgId);
    const admins = (await members(orgId).where('status', '==', 'active').where('role', 'in', ['owner', 'admin']).get()).docs.map(d => String(d.get('email'))).filter(isEmail);
    const msg = joinRequestEmail({ requester: who.name || who.email || 'Una persona', orgName: org?.name ?? 'tu empresa', link: `${appUrl()}/empresa/usuarios` });
    await Promise.all(admins.slice(0, 5).map(a => sendEmail(a, msg).catch(e => console.warn('[orgs] join request email', (e as Error).message))));
  }
}

export async function pendingProposals(orgId: string, actorUid: string) {
  await requireManager(orgId, actorUid);
  const s = await proposals().where('orgId', '==', orgId).where('status', '==', 'pending').get();
  return s.docs.map(d => ({ uid: String(d.get('uid')), email: String(d.get('email')), name: d.get('name') ?? null, createdAt: toMs(d.get('createdAt')) }));
}

export async function decideProposal(orgId: string, actorUid: string, uid: string, approve: boolean, opts: { role?: unknown; scope?: unknown } = {}) {
  const { org } = await requireManager(orgId, actorUid);
  const ref = proposals().doc(`${orgId}_${uid}`);
  const role = (ROLES.includes(opts.role as OrgRole) && opts.role !== 'owner' ? opts.role : 'editor') as OrgRole;
  const scope = (opts.scope === 'assigned' ? 'assigned' : 'all') as OrgScope;
  if (approve) {
    const err = seatError(org, await seatUsage(orgId));
    if (err) throw err;
  }
  await db().runTransaction(async tx => {
    const p = await tx.get(ref);
    if (!p.exists || p.get('status') !== 'pending') throw new OrgError('not_found', 'Esta solicitud ya no está pendiente.', 404);
    // The domain must still be one of the organisation's (an admin may have removed it meanwhile).
    if (approve && !org.domains.includes(domainOf(p.get('email')))) throw new OrgError('domain_changed', 'El dominio de este email ya no es de la empresa.', 409);
    tx.update(ref, { status: approve ? 'approved' : 'declined', decidedBy: actorUid, decidedAt: FieldValue.serverTimestamp() });
    if (approve) {
      addMembershipTx(tx, orgId, uid, { role, scope, email: String(p.get('email')), name: p.get('name') ?? null, invitedBy: actorUid, via: 'domain' });
      // They asked to join to work there: open the org space on their next visit.
      tx.set(users().doc(uid), { activeSpace: { kind: 'org', orgId } }, { merge: true });
    }
  });
}

// ── Organisation settings ────────────────────────────────────────────────────

export async function updateOrgSettings(orgId: string, actorUid: string, patch: { name?: unknown; labels?: unknown; domains?: unknown }) {
  await requireManager(orgId, actorUid);
  const set: Record<string, unknown> = {};
  if (typeof patch.name === 'string') {
    const n = patch.name.trim();
    if (n.length < 2 || n.length > 120) throw new OrgError('invalid', 'El nombre debe tener entre 2 y 120 caracteres.');
    set.name = n;
  }
  if (patch.labels && typeof patch.labels === 'object') {
    const l = patch.labels as Record<string, unknown>;
    const clean: OrgLabels = {};
    for (const k of ['clients', 'partners', 'providers'] as const) {
      const v = typeof l[k] === 'string' ? (l[k] as string).trim().slice(0, 40) : '';
      if (v) clean[k] = v;
    }
    set.labels = clean;
  }
  if (patch.domains !== undefined) {
    const { domains, rejected } = cleanDomains(patch.domains);
    if (rejected.length) throw new OrgError('invalid_domain', `Estos dominios no se pueden usar: ${rejected.join(', ')}. Los dominios de correo públicos (gmail.com, outlook.com…) nunca son de una empresa.`);
    set.domains = domains.slice(0, 10);
  }
  if (Object.keys(set).length) await orgs().doc(orgId).set({ ...set, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

// ── Manual provisioning (D9: sales-only until self-service) ──────────────────

export interface ProvisionInput {
  name: string; legalName?: string | null; taxId?: string | null; country?: string; planTier: OrgTier;
  ownerEmail: string; domains?: string[]; extraSeats?: number; monthlyCredits?: number | null;
  interval?: 'monthly' | 'annual'; templates?: { nda?: 'mobilityforwork' };
}

/** Validates and builds what provisioning would write (dry-run friendly). */
export async function planProvision(input: ProvisionInput) {
  if (!input?.name || String(input.name).trim().length < 2) throw new OrgError('invalid', 'Falta el nombre de la empresa.');
  if (!isOrgTier(input.planTier)) throw new OrgError('invalid', 'Plan no válido (EmpresaInicial, EmpresaNegocio o EmpresaMedida).');
  if (!isEmail(input.ownerEmail)) throw new OrgError('invalid_email', 'Email del propietario no válido.');
  const { domains, rejected } = cleanDomains(input.domains ?? []);
  if (rejected.length) throw new OrgError('invalid_domain', `Dominios no válidos o públicos: ${rejected.join(', ')}`);
  const defaults = tierDefaults(input.planTier);
  const extraSeats = Math.max(0, Math.floor(Number(input.extraSeats) || 0));
  if (defaults.seatsMax !== null && defaults.seatsIncluded + extraSeats > defaults.seatsMax) {
    throw new OrgError('tier_max', `Este plan admite hasta ${defaults.seatsMax} usuarios.`);
  }
  let owner;
  try { owner = await authAdmin().getUserByEmail(input.ownerEmail.trim().toLowerCase()); }
  catch { throw new OrgError('owner_not_found', 'El propietario debe tener ya una cuenta en Avocat con ese email.', 404); }
  const orgId = orgs().doc().id;
  const now = Date.now();
  const org = {
    name: input.name.trim(), legalName: input.legalName ?? null, taxId: input.taxId ?? null, country: (input.country ?? 'ES').toUpperCase(),
    // verifiedDomains: checked by Avocat here; the member directory only ever uses these.
    planTier: input.planTier, ...defaults, extraSeats, domains, verifiedDomains: domains, ownerUid: owner.uid, labels: {},
    monthlyCredits: input.planTier === 'EmpresaMedida' ? (input.monthlyCredits ?? null) : null,
    templates: input.templates ?? {},
    billing: { status: 'active', item: TIER_PLAN[input.planTier], country: (input.country ?? 'ES').toUpperCase(), interval: input.interval ?? 'monthly', anchor: now, source: 'manual' },
  };
  return { orgId, org, owner: { uid: owner.uid, email: (owner.email ?? input.ownerEmail).toLowerCase(), name: owner.displayName ?? null } };
}

export async function provisionOrg(input: ProvisionInput, adminUid: string) {
  const p = await planProvision(input);
  await db().runTransaction(async tx => {
    tx.set(orgs().doc(p.orgId), { ...p.org, createdAt: FieldValue.serverTimestamp(), createdBy: adminUid, updatedAt: FieldValue.serverTimestamp() });
    addMembershipTx(tx, p.orgId, p.owner.uid, { role: 'owner', scope: 'all', email: p.owner.email, name: p.owner.name, invitedBy: adminUid, via: 'provision' });
  });
  return p;
}

/** Days left for an invite (UI). */
export const daysLeft = (expiresAt: number, now = Date.now()) => Math.max(0, Math.ceil((expiresAt - now) / DAY));

// ── "Personas de tu dominio en Avocat" ───────────────────────────────────────

/**
 * Owner/admin only: Avocat accounts with a verified email on the org's verified domains that aren't in the
 * org yet (nor invited, nor declined). Name + email only; joining still needs the person to accept.
 */
export async function domainDirectory(orgId: string, actorUid: string) {
  await requireManager(orgId, actorUid);
  const verified = ((await orgs().doc(orgId).get()).get('verifiedDomains') as string[] | undefined) ?? [];
  if (!verified.length) return { domains: [], people: [] };
  const [mem, inv, declined] = await Promise.all([
    members(orgId).get(),
    openInvites(orgId),
    proposals().where('orgId', '==', orgId).where('status', 'in', ['dismissed', 'declined']).get(),
  ]);
  const exclude = new Set<string>([...mem.docs.filter(d => d.get('status') !== 'removed').map(d => d.id), ...declined.docs.map(d => String(d.get('uid')))]);
  const invited = new Set(inv.map(d => String(d.get('email')).toLowerCase()));
  const accounts: { uid: string; email: string; name: string | null; emailVerified: boolean; disabled: boolean }[] = [];
  let token: string | undefined;
  do {
    const page = await authAdmin().listUsers(1000, token);
    for (const u of page.users) if (u.email) accounts.push({ uid: u.uid, email: u.email.toLowerCase(), name: u.displayName ?? null, emailVerified: u.emailVerified, disabled: u.disabled });
    token = page.pageToken;
  } while (token && accounts.length < 50_000);
  const people = directoryCandidates(accounts, verified, exclude, invited).slice(0, 200).map(a => ({ email: a.email, name: a.name }));
  return { domains: verified, people };
}

/** Avocat admin: the org's email domains, confirmed by Avocat (proposals + member directory use them). */
export async function setVerifiedDomains(orgId: string, list: unknown) {
  if (!isValidOrgId(orgId)) throw new OrgError('not_found', 'Empresa no encontrada.', 404);
  const { domains, rejected } = cleanDomains(list);
  if (rejected.length) throw new OrgError('invalid_domain', `Dominios no válidos o públicos: ${rejected.join(', ')}`);
  const ref = orgs().doc(orgId);
  if (!(await ref.get()).exists) throw new OrgError('not_found', 'Empresa no encontrada.', 404);
  await ref.update({ domains: domains.slice(0, 10), verifiedDomains: domains.slice(0, 10), updatedAt: FieldValue.serverTimestamp() });
  return domains.slice(0, 10);
}
