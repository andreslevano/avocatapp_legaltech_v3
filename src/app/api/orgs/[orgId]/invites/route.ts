// POST /api/orgs/{orgId}/invites { email, role, scope } — invite by email (owner/admin). Takes a seat.
import { NextRequest, NextResponse } from 'next/server';
import { createInvite, orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';

export async function POST(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const b = await jsonBody(req);
    const inv = await createInvite(params.orgId, c, { email: b.email, role: b.role, scope: b.scope });
    // The link is returned so the admin can share it if email isn't configured.
    return NextResponse.json({ invite: inv });
  } catch (e) { return orgErrorResponse(e); }
}
