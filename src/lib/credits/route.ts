// One call per billable route (docs/empresa/PLAN.md §2): charge before the expensive work, refund on
// failure. Same behaviour everywhere:
//   · legacy (until CREDITS_MODE=enforce): Particular pays 1 credit per tool action from
//     users.creditos_disponibles and is refused at 0 — exactly today's rule, for the tools that had it;
//   · engine: shadow → ledger only, never blocks; enforce → 402 { code: 'insufficient_credits' };
//   · an engine failure never blocks the user (fails open and logs), like the payment gate.

import { NextResponse } from 'next/server';
import type { CreditActionId } from '@/lib/pricing';
import {
  consume, creditsMode, idempotencyKeyFrom, InsufficientCreditsError, legacyCharge, legacyRefund, MemberLimitError, refund,
  type ChargeMeta, type ChargeResult,
} from './server';
import { resolveSpace } from '@/lib/orgs/server';
import type { Subject } from './core';

export const INSUFFICIENT_MESSAGE = 'No te quedan créditos suficientes. Compra un pack o cambia de plan para seguir.';

export interface Charge {
  result: ChargeResult | null;
  key: string;
  /** Gives everything back (engine + legacy). Safe to call more than once. */
  refund: (reason: string) => Promise<void>;
}

export interface ChargeOptions {
  /** This tool charged Particular 1 credit before the engine (generación, análisis, extracción). */
  legacy?: boolean;
  /** Never block (best-effort top-ups). */
  allowPartial?: boolean;
  /** CORS headers for routes called straight from the browser (Cloud Run). */
  headers?: Record<string, string>;
  /** Explicit idempotency key (else the Idempotency-Key header, else a random one). */
  key?: string;
  /** Legacy key when one legacy credit covers several engine charges (a batch of files). */
  legacyKey?: string;
}

export function insufficientResponse(balance: number | null, cost: number | null, headers?: Record<string, string>) {
  return NextResponse.json(
    { error: INSUFFICIENT_MESSAGE, code: 'insufficient_credits', balance, cost },
    { status: 402, headers },
  );
}

export async function chargeForRequest(
  req: Request,
  caller: { uid: string; email?: string | null },
  action: CreditActionId,
  meta: ChargeMeta,
  opts: ChargeOptions = {},
): Promise<Charge | NextResponse> {
  const key = opts.key ?? idempotencyKeyFrom(req);
  const mode = creditsMode();
  let legacyLog: string | null = null;

  // Empresa space (phase 3): the organisation's shared pool pays; the legacy Particular charge is personal only.
  let subject: Subject = { kind: 'user', uid: caller.uid };
  if (mode !== 'off') {
    try {
      const sp = await resolveSpace(caller.uid);
      if (sp.org) subject = { kind: 'org', orgId: sp.org.id, memberUid: caller.uid };
    } catch (e) { console.error('[credits] space lookup failed (personal)', (e as Error).message); }
  }

  if (opts.legacy && mode !== 'enforce' && subject.kind === 'user') {
    try {
      const l = await legacyCharge(caller.uid, opts.legacyKey ?? key, String(meta.tool ?? meta.route));
      if (!l.ok) return insufficientResponse(0, 1, opts.headers);
      if (l.charged) legacyLog = l.logId;
    } catch (e) {
      console.error('[credits] legacy charge failed (allowed)', (e as Error).message);
    }
  }

  let result: ChargeResult | null = null;
  try {
    result = await consume(subject, caller, action, key, meta, { allowPartial: opts.allowPartial });
  } catch (e) {
    if (e instanceof InsufficientCreditsError) {
      if (legacyLog) await legacyRefund(caller.uid, legacyLog).catch(() => undefined);
      return insufficientResponse(e.balance, e.cost, opts.headers);
    }
    if (e instanceof MemberLimitError) {
      return NextResponse.json({ error: e.message, code: 'insufficient_credits', reason: 'member_limit', balance: e.remaining, cost: e.cost }, { status: 402, headers: opts.headers });
    }
    console.error('[credits] charge failed (allowed)', action, (e as Error).message);
  }

  let done = false;
  return {
    result, key,
    refund: async (reason: string) => {
      if (done) return;
      done = true;
      await Promise.all([
        result?.ledgerId && !result.duplicate ? refund(result.ledgerId, reason).catch(e => console.error('[credits] refund failed', (e as Error).message)) : null,
        legacyLog ? legacyRefund(caller.uid, legacyLog).catch(e => console.error('[credits] legacy refund failed', (e as Error).message)) : null,
      ]);
    },
  };
}

export const isChargeResponse = (c: Charge | NextResponse): c is NextResponse => c instanceof NextResponse;
