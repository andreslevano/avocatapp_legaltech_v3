// GET /api/orgs/{orgId}/members — Usuarios y accesos (owner/admin): members, open invites, pending
// domain requests and seats.
import { NextRequest, NextResponse } from 'next/server';
import { seatCheck, seatLimit } from '@/lib/orgs/core';
import { listInvites, listMembers, orgErrorResponse, pendingProposals, requireManager, seatUsage } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';
import { seatPriceLabel } from '@/lib/pricing';
import { TIER_PLAN } from '@/lib/orgs/core';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const { org, me } = await requireManager(params.orgId, c.uid);
    const [members, invites, proposals, used] = await Promise.all([
      listMembers(org.id), listInvites(org.id, c.uid), pendingProposals(org.id, c.uid), seatUsage(org.id),
    ]);
    const check = seatCheck(org, used);
    return NextResponse.json({
      org: { id: org.id, name: org.name, planTier: org.planTier, domains: org.domains, labels: org.labels ?? {} },
      me: { uid: me.uid, role: me.role },
      members, invites, proposals,
      seats: { used, limit: seatLimit(org), included: org.seatsIncluded, extra: org.extraSeats, max: org.seatsMax, canInvite: check.ok, reason: check.ok ? null : check.reason, extraPrice: seatPriceLabel(TIER_PLAN[org.planTier]) },
    });
  } catch (e) { return orgErrorResponse(e); }
}
