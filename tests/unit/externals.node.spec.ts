import { expect, test } from '@playwright/test';
import { awaitingNegotiation, awaitingSignature, cleanExternal, externalsCheck, isCommentText, relationshipLabel, sharedVisible } from '@/lib/orgs/externals-core';

test('externals: clean input, defaults, plan limit (25 / 250 / unlimited)', () => {
  expect(cleanExternal({ email: ' Juan@Partner.com ', relationship: 'partner', role: 'signer', name: ' Juan ' }))
    .toEqual({ ok: true, value: { email: 'juan@partner.com', name: 'Juan', relationship: 'partner', role: 'signer', clientId: null } });
  expect(cleanExternal({ email: 'x@y.es', relationship: 'boss', role: 'admin' })).toMatchObject({ ok: true, value: { relationship: 'client', role: 'viewer' } });
  expect(cleanExternal({ email: 'nope' })).toMatchObject({ ok: false });
  expect(externalsCheck(25, 24)).toEqual({ ok: true, free: 1 });
  expect(externalsCheck(25, 25)).toEqual({ ok: false, limit: 25 });
  expect(externalsCheck(null, 9999)).toEqual({ ok: true, free: null });
});

test('portal visibility: verified email, active external of THAT org, and in the share list', () => {
  const doc = { orgId: 'acme01', sharedWithEmails: ['juan@partner.com'] };
  const juan = { email: 'Juan@Partner.com', emailVerified: true };
  expect(sharedVisible(doc, juan, new Set(['acme01']))).toBe(true);
  expect(sharedVisible(doc, { ...juan, emailVerified: false }, new Set(['acme01']))).toBe(false);
  expect(sharedVisible(doc, juan, new Set(['other9']))).toBe(false);                       // removed / external elsewhere
  expect(sharedVisible({ ...doc, sharedWithEmails: [] }, juan, new Set(['acme01']))).toBe(false);
  expect(sharedVisible({ userId: 'ana', sharedWithEmails: ['juan@partner.com'] } as never, juan, new Set(['acme01']))).toBe(false); // personal doc
  expect(sharedVisible(null, juan, new Set(['acme01']))).toBe(false);
});

test('pending for the external: their turn to sign / to review', () => {
  const r = { status: 'sent', recipients: [{ role: 'owner', email: 'a@acme.es', status: 'completed' }, { role: 'signer', email: 'juan@partner.com', status: 'delivered' }] };
  expect(awaitingSignature(r, 'JUAN@partner.com')).toBe(true);
  expect(awaitingSignature({ ...r, status: 'completed' }, 'juan@partner.com')).toBe(false);
  expect(awaitingSignature(r, 'a@acme.es')).toBe(false);
  expect(awaitingNegotiation({ status: 'en_revision', turn: 'tercero', counterparty: { email: 'juan@partner.com' } }, 'juan@partner.com')).toBe(true);
  expect(awaitingNegotiation({ status: 'en_revision', turn: 'propietario', counterparty: { email: 'juan@partner.com' } }, 'juan@partner.com')).toBe(false);
});

test('labels follow the org names; comments are bounded', () => {
  expect(relationshipLabel(null, 'provider')).toBe('Proveedor');
  expect(relationshipLabel({ labels: { clients: 'Pacientes' } }, 'client')).toBe('Paciente');
  expect(relationshipLabel({ labels: { clients: 'Pacientes' } }, 'client', true)).toBe('Pacientes');
  expect(relationshipLabel({ labels: { providers: 'Colaboradores' } }, 'provider')).toBe('Colaborador');
  expect(relationshipLabel({ labels: { partners: 'Socios' } }, 'partner')).toBe('Socio');
  expect(isCommentText('  ')).toBe(false);
  expect(isCommentText('ok')).toBe(true);
  expect(isCommentText('x'.repeat(2001))).toBe(false);
});
