// GET /api/orgs/me — the caller's organisations, active space and "Únete a {Empresa}" proposals.
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { myOrgs, orgErrorResponse, proposalsFor } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const [mine, proposals, shared] = await Promise.all([
      myOrgs(c.uid), proposalsFor(c),
      c.email && c.emailVerified ? db().collection('org_externals').where('email', '==', c.email.toLowerCase()).get() : null,
    ]);
    const sharedWithMe = shared ? shared.docs.filter(d => d.get('status') === 'active').length : 0;
    return NextResponse.json({ ...mine, proposals, sharedWithMe });
  } catch (e) { return orgErrorResponse(e); }
}
