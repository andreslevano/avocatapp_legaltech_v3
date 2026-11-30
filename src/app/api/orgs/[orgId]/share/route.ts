// GET  /api/orgs/{orgId}/share?kind=document|negotiation&id=… — who it's shared with.
// POST /api/orgs/{orgId}/share { kind, id, externalIds[] } — set who sees it (members who can write).
import { NextRequest, NextResponse } from 'next/server';
import { OrgError, orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';
import { shareRecord, shareState } from '@/lib/orgs/externals';

export const dynamic = 'force-dynamic';
type P = { params: { orgId: string } };
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const kindOf = (k: unknown) => (k === 'document' || k === 'negotiation' ? k : null);

export async function GET(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const kind = kindOf(req.nextUrl.searchParams.get('kind'));
    const id = req.nextUrl.searchParams.get('id') ?? '';
    if (!kind || !ID.test(id)) throw new OrgError('invalid', 'Petición no válida.');
    return NextResponse.json(await shareState(params.orgId, c.uid, kind, id));
  } catch (e) { return orgErrorResponse(e); }
}

export async function POST(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const b = await jsonBody(req);
    const kind = kindOf(b.kind);
    if (!kind || typeof b.id !== 'string' || !ID.test(b.id)) throw new OrgError('invalid', 'Petición no válida.');
    return NextResponse.json(await shareRecord(params.orgId, c, kind, b.id, b.externalIds));
  } catch (e) { return orgErrorResponse(e); }
}
