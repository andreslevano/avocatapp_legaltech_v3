import { NextRequest, NextResponse } from 'next/server';
import { requirePaidCaller } from '@/lib/billing/server';
import { BROWSER_ACTIONS } from '@/lib/credits/core';
import { chargeForRequest, isChargeResponse } from '@/lib/credits/route';

export const dynamic = 'force-dynamic';

// POST /api/credits/consume { action, tool, docId? } + Idempotency-Key (ID token) — for documents the
// browser renders without an AI call (MOBIFORWORK NDA and services contract: documento, 3 credits)
// and the best-effort top-up when an agent answer is saved as a legal document (never blocks).
// Every other action is charged by its own server route.
export async function POST(req: NextRequest) {
  const caller = await requirePaidCaller(req);
  if (caller instanceof NextResponse) return caller;
  const b = (await req.json().catch(() => ({}))) as { action?: string; tool?: string; docId?: string };
  const action = (BROWSER_ACTIONS as readonly string[]).includes(String(b.action)) ? (b.action as (typeof BROWSER_ACTIONS)[number]) : null;
  if (!action) return NextResponse.json({ error: 'Acción no válida.' }, { status: 400 });
  if (!req.headers.get('Idempotency-Key')) return NextResponse.json({ error: 'Falta Idempotency-Key.' }, { status: 400 });
  const tool = typeof b.tool === 'string' ? b.tool.slice(0, 40) : 'browser';
  const charge = await chargeForRequest(req, caller, action, {
    route: '/api/credits/consume', tool, docId: typeof b.docId === 'string' ? b.docId.slice(0, 64) : null,
  }, { allowPartial: action === 'consulta-documento' });
  if (isChargeResponse(charge)) return charge;
  return NextResponse.json({ ok: true, charged: charge.result?.charged ?? 0, warn: charge.result?.warn ?? false });
}
