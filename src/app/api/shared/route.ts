// GET /api/shared — "Compartido conmigo": what Empresas share with the caller's verified email.
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';
import { portalView } from '@/lib/orgs/externals';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json(await portalView(c), { headers: { 'Cache-Control': 'no-store' } }); } catch (e) { return orgErrorResponse(e); }
}
