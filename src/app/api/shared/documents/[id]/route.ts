// GET /api/shared/documents/{id} — download link of a document shared with the caller (verified email).
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';
import { portalDocument } from '@/lib/orgs/externals';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json(await portalDocument(c, params.id), { headers: { 'Cache-Control': 'no-store' } }); } catch (e) { return orgErrorResponse(e); }
}
