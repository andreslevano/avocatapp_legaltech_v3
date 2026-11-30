// PATCH  /api/orgs/{orgId}/members/{uid} { role?, scope?, monthlyCreditLimit? } (owner/admin)
// DELETE /api/orgs/{orgId}/members/{uid} — remove a member (owner/admin) or leave (yourself).
// Removing never touches the person's personal space; the organisation keeps its data.
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse, removeMember, updateMember } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';

type P = { params: { orgId: string; uid: string } };

export async function PATCH(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const b = await jsonBody(req);
    const member = await updateMember(params.orgId, c.uid, params.uid, { role: b.role, scope: b.scope, monthlyCreditLimit: b.monthlyCreditLimit });
    return NextResponse.json({ member });
  } catch (e) { return orgErrorResponse(e); }
}

export async function DELETE(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    await removeMember(params.orgId, c.uid, params.uid);
    return NextResponse.json({ ok: true });
  } catch (e) { return orgErrorResponse(e); }
}
