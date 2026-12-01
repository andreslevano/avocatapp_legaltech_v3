// GET  /api/admin/org-requests — pending "Pasar a Empresa" requests (Avocat admins).
// POST /api/admin/org-requests { id, approve, planTier?, extraSeats?, templates?, monthlyCredits?, note? }
import { NextRequest, NextResponse } from 'next/server';
import { requireLegalAdmin } from '@/lib/legal/route-helpers';
import { orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody } from '@/lib/orgs/route';
import { decideOrgRequest, pendingRequests } from '@/lib/orgs/requests';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const uid = await requireLegalAdmin(req);
  if (uid instanceof NextResponse) return uid;
  try { return NextResponse.json({ pending: await pendingRequests() }); } catch (e) { return orgErrorResponse(e); }
}

export async function POST(req: NextRequest) {
  const uid = await requireLegalAdmin(req);
  if (uid instanceof NextResponse) return uid;
  try {
    const b = await jsonBody(req);
    if (typeof b.id !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(b.id)) return NextResponse.json({ error: 'Petición no válida.' }, { status: 400 });
    return NextResponse.json(await decideOrgRequest(b.id, uid, { approve: b.approve === true, planTier: b.planTier, extraSeats: b.extraSeats, templates: b.templates, monthlyCredits: b.monthlyCredits, note: b.note, domain: b.domain }));
  } catch (e) { return orgErrorResponse(e); }
}
