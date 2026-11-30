// POST /api/orgs/{orgId}/proposals/{uid} { approve: boolean, role?, scope? } — decide a domain request.
import { NextRequest, NextResponse } from 'next/server';
import { decideProposal, orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';

export async function POST(req: NextRequest, { params }: { params: { orgId: string; uid: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const b = await jsonBody(req);
    await decideProposal(params.orgId, c.uid, params.uid, b.approve === true, { role: b.role, scope: b.scope });
    return NextResponse.json({ ok: true });
  } catch (e) { return orgErrorResponse(e); }
}
