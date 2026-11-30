// "Pasar a Empresa" requests (D9: sales-approved until EMPRESA_SELF_SERVICE). Pure — unit tested.

import { domainOf, isPublicDomain, type OrgTier } from './core';

export interface OrgRequestInput {
  name: string; legalName: string; taxId: string; planTier: OrgTier; members: number; note: string;
  /** The requester's email domain, proposed as the org domain (only when not a public provider). */
  domain: string | null;
}

export const REQUEST_TIERS: OrgTier[] = ['EmpresaInicial', 'EmpresaNegocio', 'EmpresaMedida'];

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** Spanish NIF/CIF/NIE shape (letters + digits); other countries: 5–20 alphanumerics. */
export const isTaxId = (v: string) => /^[A-Z0-9]{5,20}$/.test(v.replace(/[\s.-]/g, '').toUpperCase());

export function validateOrgRequest(body: Record<string, unknown>, requester: { email?: string | null; emailVerified: boolean }):
  { ok: true; input: OrgRequestInput } | { ok: false; error: string } {
  const name = str(body.name, 120);
  const legalName = str(body.legalName, 160);
  const taxId = str(body.taxId, 30).replace(/[\s.-]/g, '').toUpperCase();
  const planTier = body.planTier as OrgTier;
  const members = Math.floor(Number(body.members));
  if (name.length < 2) return { ok: false, error: 'Escribe el nombre de la empresa.' };
  if (legalName.length < 2) return { ok: false, error: 'Escribe la razón social.' };
  if (!isTaxId(taxId)) return { ok: false, error: 'Revisa el NIF de la empresa.' };
  if (!REQUEST_TIERS.includes(planTier)) return { ok: false, error: 'Elige un plan de Empresa.' };
  if (!Number.isFinite(members) || members < 1 || members > 500) return { ok: false, error: 'Indica cuántas personas usarán Avocat.' };
  const d = domainOf(requester.email);
  // The org domain is the requester's own (verified) domain — never a public mailbox, never typed in.
  const domain = requester.emailVerified && d && !isPublicDomain(d) ? d : null;
  return { ok: true, input: { name, legalName, taxId, planTier, members, note: str(body.note, 1000), domain } };
}

/** Members → the tier that fits (D6): Inicial up to 6, Negocio up to 20, more → a Medida. */
export function tierForMembers(n: number): OrgTier {
  if (n <= 6) return 'EmpresaInicial';
  if (n <= 20) return 'EmpresaNegocio';
  return 'EmpresaMedida';
}
