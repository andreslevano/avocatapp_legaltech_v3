// DELETE /api/orgs/{orgId}/invites/{inviteId} — withdraw an invite (frees its seat).
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse, revokeInvite } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';

export async function DELETE(req: NextRequest, { params }: { params: { orgId: string; inviteId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    await revokeInvite(params.orgId, c.uid, params.inviteId);
    return NextResponse.json({ ok: true });
  } catch (e) { return orgErrorResponse(e); }
}
