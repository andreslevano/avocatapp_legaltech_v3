// GET /api/orgs/{orgId}/directory — "Personas de tu dominio en Avocat" (owner/admin): verified accounts on
// the org's verified domains, not in the org yet. Inviting them uses the normal invite (they accept).
import { NextRequest, NextResponse } from 'next/server';
import { domainDirectory, orgErrorResponse } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    return NextResponse.json(await domainDirectory(params.orgId, c.uid), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return orgErrorResponse(e); }
}
