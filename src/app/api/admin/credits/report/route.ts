import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase-admin';
import { requireLegalAdmin } from '@/lib/legal/route-helpers';
import { buildReport, type LedgerRow } from '@/lib/credits/report';
import { creditsMode } from '@/lib/credits/server';

export const dynamic = 'force-dynamic';

const MAX_ROWS = 20_000;
const day = (s: string | null, fallback: number) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : fallback);

// GET /api/admin/credits/report?from=YYYY-MM-DD&to=YYYY-MM-DD (admins only) → usage by action and plan.
export async function GET(req: NextRequest) {
  const admin = await requireLegalAdmin(req);
  if (admin instanceof NextResponse) return admin;
  const now = Date.now();
  const from = day(req.nextUrl.searchParams.get('from'), now - 30 * 86_400_000);
  const to = day(req.nextUrl.searchParams.get('to'), now) + 86_400_000; // inclusive day
  const snap = await db().collection('credit_ledger')
    .where('createdAt', '>=', Timestamp.fromMillis(from)).where('createdAt', '<', Timestamp.fromMillis(to))
    .limit(MAX_ROWS).get();
  const rows = snap.docs.map(d => d.data() as LedgerRow);
  return NextResponse.json({ mode: creditsMode(), from, to: to - 86_400_000, truncated: snap.size >= MAX_ROWS, ...buildReport(rows) });
}
