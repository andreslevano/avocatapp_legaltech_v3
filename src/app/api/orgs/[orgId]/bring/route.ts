// /api/orgs/{orgId}/bring — "Trae tu trabajo": a member brings personal clients, cases and documents into
// the company (src/lib/orgs/bring-server.ts). GET inventory · POST { action: 'bring' | 'dismiss', … }.
import { NextRequest, NextResponse } from 'next/server';
import { orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';
import { bringInventory, bringToOrg, cleanSelection, closeBringPrompt } from '@/lib/orgs/bring-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json(await bringInventory(params.orgId, c.uid, c.emailVerified ? c.email ?? null : null)); }
  catch (e) { return orgErrorResponse(e); }
}

export async function POST(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const b = await jsonBody(req);
    if (b.action === 'dismiss') { await closeBringPrompt(params.orgId, c.uid); return NextResponse.json({ ok: true }); }
    const { sel, mode } = cleanSelection(b);
    return NextResponse.json({ ok: true, mode, result: await bringToOrg(params.orgId, c.uid, sel, mode) });
  } catch (e) { return orgErrorResponse(e); }
}
