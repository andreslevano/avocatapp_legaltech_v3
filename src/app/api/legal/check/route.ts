import { NextRequest, NextResponse } from 'next/server';
import { requireContractsUser } from '@/lib/contracts/route-helpers';
import { legalErrorResponse } from '@/lib/legal/route-helpers';
import { ContractError } from '@/lib/contracts/server';
import { runNdaCheck } from '@/lib/legal/check-server';
import { chargeForRequest, isChargeResponse, type Charge } from '@/lib/credits/route';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/legal/check { contractId } — "Revisar cambios legales" for ONE NDA (F2 step 2).
// The page loops over 1 / several / all NDAs, one request each.
export async function POST(req: NextRequest) {
  const caller = await requireContractsUser(req);
  if (caller instanceof NextResponse) return caller;
  const b = await req.json().catch(() => null) as { contractId?: unknown } | null;
  if (typeof b?.contractId !== 'string') return NextResponse.json({ error: 'Falta el contrato.' }, { status: 400 });
  // Credits: revisión legal (5) per NDA, only when the model runs; refunded if it fails.
  let charge: Charge | null = null;
  let blocked: NextResponse | null = null;
  const contractId = b.contractId;
  try {
    const check = await runNdaCheck(caller.uid, contractId, {
      beforeAi: async () => {
        const c = await chargeForRequest(req, caller, 'revision-legal', { route: '/api/legal/check', tool: 'legal-check', contractId }, { key: `legal_${contractId}_${Date.now()}` });
        if (isChargeResponse(c)) { blocked = c; throw new Error('insufficient_credits'); }
        charge = c;
      },
    });
    return NextResponse.json({ check });
  } catch (err) {
    if (blocked) return blocked;
    await (charge as Charge | null)?.refund('legal check failed');
    if (err instanceof ContractError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    return legalErrorResponse(err);
  }
}
