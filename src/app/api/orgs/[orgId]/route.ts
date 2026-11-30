// PATCH /api/orgs/{orgId} { name?, labels?, domains? } — organisation settings (owner/admin).
import { NextRequest, NextResponse } from 'next/server';
import { getOrg, orgErrorResponse, updateOrgSettings } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';

export async function PATCH(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    await updateOrgSettings(params.orgId, c.uid, await jsonBody(req));
    const org = await getOrg(params.orgId);
    return NextResponse.json({ org: org && { id: org.id, name: org.name, labels: org.labels, domains: org.domains } });
  } catch (e) { return orgErrorResponse(e); }
}
