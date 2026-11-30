import { NextRequest, NextResponse } from 'next/server';
import { requireCaller } from '@/lib/data-requests/server';
import { db } from '@/lib/firebase-admin';
import { creditsMode, creditsUiVisible, viewFor } from '@/lib/credits/server';
import { resolveSpace } from '@/lib/orgs/server';
import { DEFAULT_COUNTRY, isCountryCode, packEnvName, signaturePackEnvName } from '@/lib/pricing';

export const dynamic = 'force-dynamic';

// GET /api/credits/balance (ID token) → the caller's credits view + whether the UI shows credits.
export async function GET(req: NextRequest) {
  const caller = await requireCaller(req);
  if (caller instanceof NextResponse) return caller;
  const mode = creditsMode();
  const visible = creditsUiVisible();
  if (mode === 'off') return NextResponse.json({ mode, visible: false });
  try {
    const user = await db().collection('users').doc(caller.uid).get();
    // Empresa space: the organisation's shared pool (+ this member's monthly limit).
    const space = await resolveSpace(caller.uid, user.data() ?? null);
    const subject = space.org ? { kind: 'org' as const, orgId: space.org.id, memberUid: caller.uid } : { kind: 'user' as const, uid: caller.uid };
    const view = await viewFor(caller.uid, caller.email, subject);
    const raw = (space.org ? space.org.country : (user.get('billing.country') ?? user.get('country'))) as string | undefined;
    const country = raw && isCountryCode(raw) ? raw.toUpperCase() as Parameters<typeof packEnvName>[0] : DEFAULT_COUNTRY;
    const has = (name: string) => /^price_/.test(process.env[name]?.trim() ?? '');
    // Org packs are bought with the Empresa checkout (EMPRESA_SELF_SERVICE); not from a member's sheet yet.
    return NextResponse.json({
      mode, visible, country, ...view,
      space: space.org ? { kind: 'org', orgId: space.org.id, orgName: space.org.name } : { kind: 'personal' },
      packAvailable: !space.org && has(packEnvName(country)), signaturePackAvailable: !space.org && has(signaturePackEnvName(country)),
    });
  } catch (e) {
    console.error('[credits/balance]', (e as Error).message);
    return NextResponse.json({ mode, visible: false });
  }
}
