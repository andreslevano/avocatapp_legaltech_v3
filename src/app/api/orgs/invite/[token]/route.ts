// GET  /api/orgs/invite/{token} — what the invite is (organisation, role, email, state); no login needed.
// POST /api/orgs/invite/{token} — the signed-in invitee accepts (explicit consent).
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/ratelimit';
import { clientIp } from '@/lib/data-requests/server';
import { acceptInvite, orgErrorResponse, peekInvite } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';

export const dynamic = 'force-dynamic';

const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_, a: string, b: string, d: string) => `${a}${'•'.repeat(Math.min(6, b.length))}${d}`);

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  if (!checkRateLimit(`org-invite:${clientIp(req)}`).allowed) return NextResponse.json({ error: 'Demasiados intentos.' }, { status: 429 });
  const p = await peekInvite(params.token).catch(() => null);
  if (!p) return NextResponse.json({ error: 'Esta invitación no existe.', code: 'not_found' }, { status: 404 });
  return NextResponse.json({ orgName: p.orgName, role: p.role, email: maskEmail(p.email), state: p.state });
}

export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    return NextResponse.json(await acceptInvite(params.token, c));
  } catch (e) { return orgErrorResponse(e); }
}
