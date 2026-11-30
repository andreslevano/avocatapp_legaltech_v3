// Organisation-specific document templates (validated by the organisation's lawyer). Pure, client-safe.
// In an Empresa space the organisation decides (membership). In the personal space, a user gets the
// template when their email is at its domain and verified (sign-up doesn't prove ownership — same rule
// as src/lib/preview.ts), or when named here.

import { PREVIEW_NAMED_EMAILS, type Identity } from '@/lib/preview';
import { MFW_NDA_TEMPLATE } from './mobiforwork-nda';

export type OrgNdaTemplate = 'mobilityforwork';

const NAMED: Record<OrgNdaTemplate, string[]> = {
  mobilityforwork: PREVIEW_NAMED_EMAILS.filter(e => e.endsWith('@mobilityforwork.es')),
};

/**
 * The organisation template for this person in their active space (phase 3, C14):
 * - Empresa space → the organisation's own templates (orgs/{id}.templates.nda), by membership;
 * - personal space → today's rule (verified @mobilityforwork.es email or a named email), kept as a
 *   fallback until the MOBIFORWORK organisation is provisioned (scripts/orgs/provision-mobiforwork.ts).
 */
export function orgNdaTemplateFor(who: Identity, org?: { templates?: { nda?: string } | null } | null): OrgNdaTemplate | null {
  if (org) return org.templates?.nda === 'mobilityforwork' ? 'mobilityforwork' : null;
  const email = (typeof who === 'string' ? who : who?.email)?.trim().toLowerCase();
  if (!email) return null;
  const verified = typeof who === 'object' && who !== null && who.emailVerified === true;
  if (email.split('@')[1] === MFW_NDA_TEMPLATE.domain && (verified || NAMED.mobilityforwork.includes(email))) return 'mobilityforwork';
  return null;
}
