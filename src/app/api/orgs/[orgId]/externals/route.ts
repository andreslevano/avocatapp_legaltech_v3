// GET  /api/orgs/{orgId}/externals — externals with portal access (members who can write; for sharing).
// POST /api/orgs/{orgId}/externals { email, name?, relationship, role, clientId? } — give access (owner/admin).
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';
import { addExternal, listExternals } from '@/lib/orgs/externals';

export const dynamic = 'force-dynamic';
type P = { params: { orgId: string } };

export async function GET(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json(await listExternals(params.orgId, c.uid)); } catch (e) { return orgErrorResponse(e); }
}

export async function POST(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json({ external: await addExternal(params.orgId, c, await jsonBody(req)) }); } catch (e) { return orgErrorResponse(e); }
}
