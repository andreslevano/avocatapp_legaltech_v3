// GET /api/orgs/me — the caller's organisations, active space and "Únete a {Empresa}" proposals.
import { NextRequest, NextResponse } from 'next/server';
import { myOrgs, orgErrorResponse, proposalsFor } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const [mine, proposals] = await Promise.all([myOrgs(c.uid), proposalsFor(c)]);
    return NextResponse.json({ ...mine, proposals });
  } catch (e) { return orgErrorResponse(e); }
}
