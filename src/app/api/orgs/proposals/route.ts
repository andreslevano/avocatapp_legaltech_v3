// POST /api/orgs/proposals { orgId, action: 'request' | 'dismiss' } — answer "Únete a {Empresa}".
// A request is NOT a membership: an admin of the organisation approves it (D10).
import { NextRequest, NextResponse } from 'next/server';
import { answerProposal, OrgError, orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';

export async function POST(req: NextRequest) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const b = await jsonBody(req);
    if (typeof b.orgId !== 'string' || (b.action !== 'request' && b.action !== 'dismiss')) throw new OrgError('invalid', 'Petición no válida.');
    await answerProposal(c, b.orgId, b.action);
    return NextResponse.json({ ok: true });
  } catch (e) { return orgErrorResponse(e); }
}
