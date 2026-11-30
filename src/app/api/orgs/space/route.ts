// POST /api/orgs/space { space: { kind: 'personal' } | { kind: 'org', orgId } } — switch the active space.
import { NextRequest, NextResponse } from 'next/server';
import { parseSpace } from '@/lib/orgs/core';
import { orgErrorResponse, setActiveSpace } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';

export async function POST(req: NextRequest) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const space = await setActiveSpace(c.uid, parseSpace((await jsonBody(req)).space));
    return NextResponse.json({ space });
  } catch (e) { return orgErrorResponse(e); }
}
