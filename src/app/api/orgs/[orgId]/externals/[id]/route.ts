// PATCH  /api/orgs/{orgId}/externals/{id} { role?, relationship?, name? } (owner/admin)
// DELETE /api/orgs/{orgId}/externals/{id} — remove access (and every share) (owner/admin)
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';
import { removeExternal, updateExternal } from '@/lib/orgs/externals';

type P = { params: { orgId: string; id: string } };

export async function PATCH(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { await updateExternal(params.orgId, c.uid, params.id, await jsonBody(req)); return NextResponse.json({ ok: true }); } catch (e) { return orgErrorResponse(e); }
}

export async function DELETE(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { await removeExternal(params.orgId, c.uid, params.id); return NextResponse.json({ ok: true }); } catch (e) { return orgErrorResponse(e); }
}
