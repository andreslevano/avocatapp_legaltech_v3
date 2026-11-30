import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { syncAccount, syncCandidates } from '@/lib/credits/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// POST /api/cron/credits  (Authorization: Bearer <CRON_SECRET>)
//   { uid }  → sync one account right after a Stripe event (functions/src/index.ts webhook)
//   {}       → daily job (functions/src/credits-sync.ts `creditsDaily`): monthly plan grants on each
//              subscription's anniversary (monthly and annual, D2), rollover / expiry (D1), pending packs.
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? '';
  const auth = req.headers.get('Authorization') ?? '';
  if (secret.length < 32 || !auth.startsWith('Bearer ') || !sameSecret(auth.slice(7), secret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = await req.json().catch(() => ({})) as { uid?: unknown };
  if (typeof body.uid === 'string' && /^[A-Za-z0-9]{1,128}$/.test(body.uid)) {
    try { return NextResponse.json(await syncAccount(body.uid)); }
    catch (e) { console.error('[cron/credits] sync', (e as Error).message); return NextResponse.json({ error: 'sync failed' }, { status: 500 }); }
  }
  const started = Date.now();
  const uids = await syncCandidates();
  let ok = 0, failed = 0, granted = 0, packs = 0;
  for (const uid of uids) {
    if (Date.now() - started > 270_000) break; // leave room; the next run continues
    try { const r = await syncAccount(uid); ok++; granted += r.planGranted; packs += r.packs + r.signaturePacks; }
    catch (e) { failed++; console.error('[cron/credits] sync', uid.slice(0, 6), (e as Error).message); }
  }
  const summary = { candidates: uids.length, ok, failed, planCreditsGranted: granted, packsApplied: packs };
  console.log('[cron/credits]', JSON.stringify(summary));
  return NextResponse.json(summary);
}
