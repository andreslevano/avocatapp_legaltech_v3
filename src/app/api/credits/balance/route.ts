import { NextRequest, NextResponse } from 'next/server';
import { requireCaller } from '@/lib/data-requests/server';
import { db } from '@/lib/firebase-admin';
import { creditsMode, creditsUiVisible, viewFor } from '@/lib/credits/server';
import { DEFAULT_COUNTRY, isCountryCode, packEnvName } from '@/lib/pricing';

export const dynamic = 'force-dynamic';

// GET /api/credits/balance (ID token) → the caller's credits view + whether the UI shows credits.
export async function GET(req: NextRequest) {
  const caller = await requireCaller(req);
  if (caller instanceof NextResponse) return caller;
  const mode = creditsMode();
  const visible = creditsUiVisible();
  if (mode === 'off') return NextResponse.json({ mode, visible: false });
  try {
    const [view, user] = await Promise.all([viewFor(caller.uid, caller.email), db().collection('users').doc(caller.uid).get()]);
    const raw = (user.get('billing.country') ?? user.get('country')) as string | undefined;
    const country = raw && isCountryCode(raw) ? raw.toUpperCase() as Parameters<typeof packEnvName>[0] : DEFAULT_COUNTRY;
    const packAvailable = /^price_/.test(process.env[packEnvName(country)]?.trim() ?? '');
    return NextResponse.json({ mode, visible, packAvailable, ...view });
  } catch (e) {
    console.error('[credits/balance]', (e as Error).message);
    return NextResponse.json({ mode, visible: false });
  }
}
