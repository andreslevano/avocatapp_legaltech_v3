// GET  /api/orgs/requests — the caller's latest "Pasar a Empresa" request (or null) + whether they pay a
//                            personal subscription (reminder on approval).
// POST /api/orgs/requests { name, legalName, taxId, planTier, members, note } — ask Avocat to create it.
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';
import { createOrgRequest, latestRequestFor } from '@/lib/orgs/requests';
import { validateOrgRequest } from '@/lib/orgs/request-core';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const [request, u] = await Promise.all([latestRequestFor(c.uid), db().collection('users').doc(c.uid).get()]);
    const status = u.get('billing.status') as string | undefined;
    return NextResponse.json({ request, personalSubscription: !!status && ['active', 'trialing', 'past_due', 'unpaid'].includes(status) });
  } catch (e) { return orgErrorResponse(e); }
}

export async function POST(req: NextRequest) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const v = validateOrgRequest(await jsonBody(req), c);
    if (!v.ok) return NextResponse.json({ error: v.error, code: 'invalid' }, { status: 400 });
    const plan = ((await db().collection('users').doc(c.uid).get()).get('plan') as string | undefined) ?? null;
    return NextResponse.json({ request: await createOrgRequest({ uid: c.uid, email: c.email, name: c.name, plan }, v.input) });
  } catch (e) { return orgErrorResponse(e); }
}
