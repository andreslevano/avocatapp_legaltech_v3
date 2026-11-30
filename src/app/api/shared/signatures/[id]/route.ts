// POST /api/shared/signatures/{id} — fresh signing link for a pending signature of the caller (external signer).
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';
import { portalSigningLink } from '@/lib/orgs/externals';

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json({ url: await portalSigningLink(c, params.id) }); } catch (e) { return orgErrorResponse(e); }
}
