// GET  /api/shared/documents/{id}/comments — the thread (external view).
// POST /api/shared/documents/{id}/comments { text } — an external comments (D10: comments, no uploads).
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/ratelimit';
import { orgErrorResponse } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';
import { addPortalComment, portalComments } from '@/lib/orgs/externals';

export const dynamic = 'force-dynamic';
type P = { params: { id: string } };

export async function GET(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try { return NextResponse.json({ comments: await portalComments(c, params.id) }); } catch (e) { return orgErrorResponse(e); }
}

export async function POST(req: NextRequest, { params }: P) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  if (!checkRateLimit(`portal-comment:${c.uid}`).allowed) return NextResponse.json({ error: 'Demasiados comentarios seguidos. Espera un minuto.' }, { status: 429 });
  try {
    await addPortalComment(c, params.id, (await jsonBody(req)).text);
    return NextResponse.json({ comments: await portalComments(c, params.id) });
  } catch (e) { return orgErrorResponse(e); }
}
