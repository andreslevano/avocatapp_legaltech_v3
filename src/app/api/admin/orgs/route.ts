// POST /api/admin/orgs — provision an organisation by hand (D9: Empresa is sold by sales until
// EMPRESA_SELF_SERVICE). Avocat admins only (users.isAdmin). Dry-run unless { apply: true }.
// GET  /api/admin/orgs — list organisations (name, tier, seats, owner).
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { requireLegalAdmin } from '@/lib/legal/route-helpers';
import { orgErrorResponse, planProvision, provisionOrg, setVerifiedDomains, type ProvisionInput } from '@/lib/orgs/server';
import { jsonBody } from '@/lib/orgs/route';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const uid = await requireLegalAdmin(req);
  if (uid instanceof NextResponse) return uid;
  const s = await db().collection('orgs').orderBy('createdAt', 'desc').limit(200).get();
  return NextResponse.json({
    orgs: s.docs.map(d => ({ id: d.id, name: d.get('name'), planTier: d.get('planTier'), seatsIncluded: d.get('seatsIncluded'), extraSeats: d.get('extraSeats'), domains: d.get('domains') ?? [], verifiedDomains: d.get('verifiedDomains') ?? [], billingStatus: d.get('billing.status') ?? null, billingSource: d.get('billing.source') ?? null })),
  });
}

export async function POST(req: NextRequest) {
  const uid = await requireLegalAdmin(req);
  if (uid instanceof NextResponse) return uid;
  try {
    const b = await jsonBody(req);
    const input = b as unknown as ProvisionInput;
    if (b.apply !== true) {
      const plan = await planProvision(input);
      return NextResponse.json({ dryRun: true, ...plan });
    }
    const done = await provisionOrg(input, uid);
    return NextResponse.json({ dryRun: false, ...done });
  } catch (e) { return orgErrorResponse(e); }
}

// PATCH /api/admin/orgs { orgId, domains: string[] } — Avocat confirms the org's email domains.
export async function PATCH(req: NextRequest) {
  const uid = await requireLegalAdmin(req);
  if (uid instanceof NextResponse) return uid;
  try {
    const b = await jsonBody(req);
    return NextResponse.json({ domains: await setVerifiedDomains(String(b.orgId ?? ''), b.domains) });
  } catch (e) { return orgErrorResponse(e); }
}
