// GET  /api/orgs/{orgId}/documents/{docId}/comments — the external comment thread on a shared document.
// POST … { text } — a member replies (write role).
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';
import { memberComments } from '@/lib/orgs/externals';

export const dynamic = 'force-dynamic';
type P = { params: { orgId: string; docId: string } };

export async function GET(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json(await memberComments(params.orgId, c.uid, params.docId)); } catch (e) { return orgErrorResponse(e); }
}

export async function POST(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json(await memberComments(params.orgId, c.uid, params.docId, (await jsonBody(req)).text ?? '')); } catch (e) { return orgErrorResponse(e); }
}
