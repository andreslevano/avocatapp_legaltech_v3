// POST /api/shared/negotiations/{id} — fresh review link for a negotiation where the caller is the other party.
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';
import { portalNegotiationLink } from '@/lib/orgs/externals';

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json({ url: await portalNegotiationLink(c, params.id) }); } catch (e) { return orgErrorResponse(e); }
}
