import { expect, test } from '@playwright/test';
import {
  canAccept, canBill, canChangeMember, canManage, canWrite, cleanCreditLimit, cleanDomains, extraSeatsFor, inviteExpiry, inviteState,
  isOrgOwnerKey, labelFor, memberLimitCheck, orgIdFromKey, orgOwnerKey, ownerKeyOf, parseSpace, proposalTargets, seatCheck, seatLimit,
  directoryCandidates, orgAccessFor, recordAllowed, seatsUsed, spaceFields, tierDefaults, visibleTo, type Member,
} from '@/lib/orgs/core';
import { aggregateUsage } from '@/lib/orgs/usage';
import { inviteEmail, joinRequestEmail } from '@/lib/orgs/emails';

const m = (role: Member['role'], extra: Partial<Member> = {}): Member => ({ uid: `u_${role}`, role, scope: 'all', status: 'active', email: `${role}@acme.es`, ...extra });

test('owner keys keep org data out of personal queries (and back)', () => {
  expect(orgOwnerKey('acme123')).toBe('org:acme123');
  expect(ownerKeyOf({ kind: 'personal' }, 'uid1')).toBe('uid1');
  expect(ownerKeyOf({ kind: 'org', orgId: 'acme123' }, 'uid1')).toBe('org:acme123');
  expect(isOrgOwnerKey('org:acme123')).toBe(true);
  expect(isOrgOwnerKey('uid1')).toBe(false);
  expect(orgIdFromKey('org:acme123')).toBe('acme123');
  expect(spaceFields({ kind: 'personal' }, 'uid1')).toEqual({ userId: 'uid1' });
  expect(spaceFields({ kind: 'org', orgId: 'acme123' }, 'uid1')).toEqual({ userId: 'org:acme123', orgId: 'acme123', createdBy: 'uid1' });
});

test('activeSpace parsing never trusts junk', () => {
  expect(parseSpace({ kind: 'org', orgId: 'acme123' })).toEqual({ kind: 'org', orgId: 'acme123' });
  expect(parseSpace({ kind: 'org', orgId: '../x' })).toEqual({ kind: 'personal' });
  expect(parseSpace({ kind: 'org' })).toEqual({ kind: 'personal' });
  expect(parseSpace(null)).toEqual({ kind: 'personal' });
});

test('roles: who writes, manages, bills; removed members do nothing', () => {
  expect(canWrite(m('viewer'))).toBe(false);
  expect(canWrite(m('editor'))).toBe(true);
  expect(canManage(m('editor'))).toBe(false);
  expect(canManage(m('admin'))).toBe(true);
  expect(canBill(m('admin'))).toBe(false);
  expect(canBill(m('owner'))).toBe(true);
  expect(canWrite(m('owner', { status: 'removed' }))).toBe(false);
  expect(canManage(m('admin', { status: 'invited' }))).toBe(false);
});

test('member changes: admins manage, nobody touches the owner or hands out ownership', () => {
  expect(canChangeMember(m('admin'), m('editor'), { role: 'viewer' })).toEqual({ ok: true });
  expect(canChangeMember(m('editor'), m('viewer'), { role: 'editor' })).toEqual({ ok: false, reason: 'forbidden' });
  expect(canChangeMember(m('admin'), m('owner'), { role: 'viewer' })).toEqual({ ok: false, reason: 'owner_protected' });
  expect(canChangeMember(m('owner'), m('editor'), { role: 'owner' })).toEqual({ ok: false, reason: 'owner_role' });
  expect(canChangeMember(m('admin'), m('owner'), null)).toEqual({ ok: false, reason: 'owner_protected' });
});

test('scope "assigned" sees only assigned records; admins always see everything', () => {
  const ana = m('editor', { uid: 'ana', scope: 'assigned' });
  expect(visibleTo(ana, { assignees: ['ana', 'luis'] })).toBe(true);
  expect(visibleTo(ana, { assignees: ['luis'] })).toBe(false);
  expect(visibleTo(ana, {})).toBe(false);
  expect(visibleTo(m('editor'), {})).toBe(true);
  expect(visibleTo(m('admin', { scope: 'assigned' }), {})).toBe(true);
  expect(visibleTo(m('editor', { status: 'removed' }), { assignees: ['u_editor'] })).toBe(false);
});

test('tier defaults come from the catalogue (D6, D3, externals)', () => {
  expect(tierDefaults('EmpresaInicial')).toEqual({ seatsIncluded: 3, seatsMax: 6, externalsLimit: 25, signatureAllowance: 20 });
  expect(tierDefaults('EmpresaNegocio')).toEqual({ seatsIncluded: 10, seatsMax: 20, externalsLimit: 250, signatureAllowance: 60 });
  const medida = tierDefaults('EmpresaMedida');
  expect(medida.seatsMax).toBeNull();
  expect(medida.externalsLimit).toBeNull();
});

test('seats: included + extra; buy a seat up to the tier max, then Hablar con ventas', () => {
  const ini = { seatsIncluded: 3, extraSeats: 0, seatsMax: 6 };
  expect(seatLimit(ini)).toBe(3);
  expect(seatsUsed([{ status: 'active' }, { status: 'removed' }, { status: 'invited' }], 1)).toBe(3);
  expect(seatCheck(ini, 2)).toEqual({ ok: true, free: 1 });
  expect(seatCheck(ini, 3)).toEqual({ ok: false, reason: 'buy_seat', limit: 3, max: 6 });
  expect(seatCheck({ ...ini, extraSeats: 3 }, 6)).toEqual({ ok: false, reason: 'tier_max', limit: 6, max: 6 });
  expect(seatCheck({ seatsIncluded: 25, extraSeats: 0, seatsMax: null }, 25)).toEqual({ ok: false, reason: 'buy_seat', limit: 25, max: null });
  expect(extraSeatsFor(ini, 5)).toBe(2);
  expect(extraSeatsFor(ini, 7)).toBeNull();
  expect(extraSeatsFor(ini, 2)).toBe(0);
});

test('domains: public mail providers and junk are rejected; duplicates collapse', () => {
  const r = cleanDomains(['Acme.es', '@acme.es', 'www.acme.com', 'gmail.com', 'Outlook.es', 'not a domain', '', 'sub.acme.es']);
  expect(r.domains).toEqual(['acme.es', 'acme.com', 'sub.acme.es']);
  expect(r.rejected).toEqual(['gmail.com', 'outlook.es', 'not a domain']);
});

test('domain proposal: verified email at an org domain, never public, never for members/dismissed', () => {
  const orgs = [{ id: 'acme', domains: ['acme.es'] }, { id: 'beta', domains: ['beta.com'] }];
  expect(proposalTargets({ email: 'ana@acme.es', emailVerified: true }, orgs, new Set()).map(o => o.id)).toEqual(['acme']);
  expect(proposalTargets({ email: 'ana@acme.es', emailVerified: false }, orgs, new Set())).toEqual([]);
  expect(proposalTargets({ email: 'ana@acme.es', emailVerified: true }, orgs, new Set(['acme']))).toEqual([]);
  expect(proposalTargets({ email: 'ana@acme.es', emailVerified: true }, orgs, new Set(), new Set(['acme']))).toEqual([]);
  // even if someone stored a public domain on an org, it is never proposed
  expect(proposalTargets({ email: 'ana@gmail.com', emailVerified: true }, [{ id: 'x', domains: ['gmail.com'] }], new Set())).toEqual([]);
});

test('invite lifecycle: pending → accepted / revoked / expired; consent needs the same verified email', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  const inv = { email: 'Ana@Acme.es', expiresAt: inviteExpiry(now), acceptedAt: null, revokedAt: null };
  expect(inviteState(inv, now)).toBe('pending');
  expect(inviteState(inv, inviteExpiry(now))).toBe('expired');
  expect(inviteState({ ...inv, acceptedAt: now }, now)).toBe('accepted');
  expect(inviteState({ ...inv, revokedAt: now }, now)).toBe('revoked');
  expect(canAccept(inv, { email: 'ana@acme.es', emailVerified: true }, now)).toEqual({ ok: true });
  expect(canAccept(inv, { email: 'luis@acme.es', emailVerified: true }, now)).toEqual({ ok: false, reason: 'email_mismatch' });
  expect(canAccept(inv, { email: 'ana@acme.es', emailVerified: false }, now)).toEqual({ ok: false, reason: 'unverified' });
  expect(canAccept({ ...inv, revokedAt: now }, { email: 'ana@acme.es', emailVerified: true }, now)).toEqual({ ok: false, reason: 'revoked' });
  expect(canAccept(inv, { email: 'ana@acme.es', emailVerified: true }, inviteExpiry(now) + 1)).toEqual({ ok: false, reason: 'expired' });
  expect(canAccept(null, { email: 'ana@acme.es', emailVerified: true }, now)).toEqual({ ok: false, reason: 'not_found' });
});

test('pooled credits: optional per-member monthly limit', () => {
  expect(memberLimitCheck(null, 999, 5)).toEqual({ ok: true, remaining: null });
  expect(memberLimitCheck(100, 95, 5)).toEqual({ ok: true, remaining: 5 });
  expect(memberLimitCheck(100, 96, 5)).toEqual({ ok: false, remaining: 4 });
  expect(memberLimitCheck(0, 0, 1)).toEqual({ ok: false, remaining: 0 });
  expect(cleanCreditLimit('')).toBeNull();
  expect(cleanCreditLimit('250')).toBe(250);
  expect(cleanCreditLimit(-1)).toBeUndefined();
  expect(cleanCreditLimit(undefined)).toBeUndefined();
});

test('custom labels for Clientes / Partners / Proveedores', () => {
  expect(labelFor({ labels: { clients: 'Pacientes' } }, 'clients')).toBe('Pacientes');
  expect(labelFor({ labels: {} }, 'providers')).toBe('Proveedores');
  expect(labelFor(null, 'partners')).toBe('Partners');
});

test('emails are escaped and say what happens to the personal space', () => {
  const e = inviteEmail({ inviterName: 'Ana <script>', orgName: 'Acme & Co', role: 'editor', link: 'https://avocatapp.com/empresa/invitacion/x', days: 14 });
  expect(e.subject).toBe('Ana <script> te invita a Acme & Co en Avocat');
  expect(e.html).not.toContain('<script>');
  expect(e.html).toContain('Acme &amp; Co');
  expect(e.text).toContain('tu espacio personal no cambia');
  expect(joinRequestEmail({ requester: 'luis@acme.es', orgName: 'Acme', link: 'x' }).html).toContain('Nadie entra sin que un administrador lo apruebe');
});

test('server record check = the rules: same space only, viewers read-only, scope assigned', () => {
  const personal = { space: { kind: 'personal' as const }, ownerKey: 'ana', uid: 'ana', member: null };
  const org = (role: Member['role'], scope: Member['scope'] = 'all') => ({ space: { kind: 'org' as const, orgId: 'acme01' }, ownerKey: 'org:acme01', uid: 'ana', member: { role, scope } });
  // isolation, both ways
  expect(recordAllowed(personal, { userId: 'ana' })).toBe(true);
  expect(recordAllowed(personal, { userId: 'org:acme01', orgId: 'acme01', createdBy: 'ana' } as never)).toBe(false);
  expect(recordAllowed(org('owner'), { userId: 'ana' })).toBe(false);
  expect(recordAllowed(org('owner'), { userId: 'org:other9' })).toBe(false);
  expect(recordAllowed(org('editor'), { ownerId: 'org:acme01' }, 'write')).toBe(true);
  // roles
  expect(recordAllowed(org('viewer'), { userId: 'org:acme01' })).toBe(true);
  expect(recordAllowed(org('viewer'), { userId: 'org:acme01' }, 'write')).toBe(false);
  // scope assigned
  expect(recordAllowed(org('editor', 'assigned'), { userId: 'org:acme01', assignees: ['luis'] })).toBe(false);
  expect(recordAllowed(org('editor', 'assigned'), { userId: 'org:acme01', assignees: ['ana'] })).toBe(true);
  expect(recordAllowed(org('editor', 'assigned'), { userId: 'org:acme01', createdBy: 'ana' })).toBe(true);
  expect(recordAllowed(org('admin', 'assigned'), { userId: 'org:acme01' })).toBe(true);
  expect(recordAllowed({ ...org('editor'), member: null }, { userId: 'org:acme01' })).toBe(false);
  expect(recordAllowed(personal, null)).toBe(false);
});

test('org access follows the org billing (manual contract, failed payment grace, cancelled)', () => {
  expect(orgAccessFor({ billing: { status: 'active', source: 'manual' } }).allowed).toBe(true);
  expect(orgAccessFor({ billing: { status: 'canceled' } })).toEqual({ allowed: false, reason: 'canceled' });
  expect(orgAccessFor({ billing: { status: 'past_due', pastDueSince: Date.now() - 86_400_000 } }).allowed).toBe(true);
  expect(orgAccessFor({ billing: { status: 'past_due', pastDueSince: Date.now() - 8 * 86_400_000 } })).toEqual({ allowed: false, reason: 'payment_failed' });
  expect(orgAccessFor(null).allowed).toBe(false);
});

test('Consumo de créditos: net usage by member and action (refunds give back, grants ignored)', () => {
  const r = aggregateUsage([
    { actorUid: 'ana', action: 'consulta', delta: -1, status: 'charged' },
    { actorUid: 'ana', action: 'documento', delta: -3, status: 'shadow' },
    { actorUid: 'luis', action: 'analisis', delta: -5, status: 'charged' },
    { actorUid: 'luis', action: 'analisis', delta: 5, status: 'refund' },
    { actorUid: 'luis', action: 'documento', delta: -3, status: 'charged' },
    { actorUid: 'system', action: 'grant_plan', delta: 2000, status: 'grant' },
    { actorUid: 'ana', action: 'firma-cupo', delta: 0, status: 'charged' },
  ]);
  expect(r.total).toBe(7);
  expect(r.byMember).toEqual([
    { uid: 'ana', credits: 4, actions: { consulta: 1, documento: 3 } },
    { uid: 'luis', credits: 3, actions: { analisis: 0, documento: 3 } },
  ]);
  expect(r.byAction).toEqual({ consulta: 1, documento: 6, analisis: 0 });
});

test('domain directory: verified accounts on verified domains, minus members, invited, declined, disabled', () => {
  const a = (uid: string, email: string, extra: object = {}) => ({ uid, email, name: uid === 'z' ? null : uid.toUpperCase(), emailVerified: true, ...extra });
  const accounts = [
    a('felix', 'felix.dia@mobilityforwork.es'), a('ana', 'ana@mobilityforwork.es'), a('luis', 'luis@mobilityforwork.es'),
    a('unv', 'unv@mobilityforwork.es', { emailVerified: false }), a('off', 'off@mobilityforwork.es', { disabled: true }),
    a('out', 'out@otra.es'), a('g', 'x@gmail.com'), a('inv', 'inv@mobilityforwork.es'), a('z', 'zoe@mobilityforwork.es'),
  ];
  const r = directoryCandidates(accounts, ['mobilityforwork.es', 'gmail.com'], new Set(['felix', 'luis']), new Set(['inv@mobilityforwork.es']));
  expect(r.map(x => x.uid)).toEqual(['ana', 'z']);
  expect(directoryCandidates(accounts, [], new Set())).toEqual([]);
});
