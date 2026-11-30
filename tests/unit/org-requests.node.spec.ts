import { expect, test } from '@playwright/test';
import { isTaxId, tierForMembers, validateOrgRequest } from '@/lib/orgs/request-core';

const ok = { name: ' MOBIFORWORK ', legalName: 'Mobility For Work S.L.', taxId: 'b-12.345.678', planTier: 'EmpresaInicial', members: 4, note: '' };

test('Pasar a Empresa: valid request; the org domain is the requester’s own verified, non-public domain', () => {
  const r = validateOrgRequest(ok, { email: 'felix.dia@mobilityforwork.es', emailVerified: true });
  expect(r).toEqual({ ok: true, input: { name: 'MOBIFORWORK', legalName: 'Mobility For Work S.L.', taxId: 'B12345678', planTier: 'EmpresaInicial', members: 4, note: '', domain: 'mobilityforwork.es' } });
  const gmail = validateOrgRequest(ok, { email: 'ana@gmail.com', emailVerified: true });
  expect(gmail.ok && gmail.input.domain).toBeNull();
  const unverified = validateOrgRequest(ok, { email: 'ana@acme.es', emailVerified: false });
  expect(unverified.ok && unverified.input.domain).toBeNull();
  // a domain typed in the body is ignored
  const typed = validateOrgRequest({ ...ok, domain: 'bigbank.com' }, { email: 'ana@acme.es', emailVerified: true });
  expect(typed.ok && typed.input.domain).toBe('acme.es');
});

test('Pasar a Empresa: refuses missing or bad fields', () => {
  const who = { email: 'a@acme.es', emailVerified: true };
  expect(validateOrgRequest({ ...ok, name: 'A' }, who)).toMatchObject({ ok: false });
  expect(validateOrgRequest({ ...ok, legalName: '' }, who)).toMatchObject({ ok: false });
  expect(validateOrgRequest({ ...ok, taxId: '12' }, who)).toMatchObject({ ok: false });
  expect(validateOrgRequest({ ...ok, planTier: 'Abogado' }, who)).toMatchObject({ ok: false });
  expect(validateOrgRequest({ ...ok, members: 0 }, who)).toMatchObject({ ok: false });
  expect(isTaxId('X1234567L')).toBe(true);
  expect(isTaxId('B-12345678')).toBe(true);
});

test('team size → plan (D6 maximums: Inicial 6, Negocio 20, more = a Medida)', () => {
  expect(tierForMembers(1)).toBe('EmpresaInicial');
  expect(tierForMembers(6)).toBe('EmpresaInicial');
  expect(tierForMembers(7)).toBe('EmpresaNegocio');
  expect(tierForMembers(20)).toBe('EmpresaNegocio');
  expect(tierForMembers(21)).toBe('EmpresaMedida');
});
