// GET /api/orgs/{orgId}/usage — Consumo de créditos (owner/admin): the pool (balance, monthly grant,
// period), usage by member and by action this period, and each member's monthly limit.
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { viewFor } from '@/lib/credits/server';
import { listMembers, orgErrorResponse, requireManager } from '@/lib/orgs/server';
import { orgCaller } from '@/lib/orgs/route';
import { aggregateUsage } from '@/lib/orgs/usage';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const { org } = await requireManager(params.orgId, c.uid);
    const sid = `o_${org.id}`;
    const [view, members, accSnap] = await Promise.all([
      viewFor(c.uid, c.email, { kind: 'org', orgId: org.id, memberUid: c.uid }),
      listMembers(org.id),
      db().collection('credit_accounts').doc(sid).get(),
    ]);
    const ps = accSnap.get('periodStart') as { toMillis?: () => number } | number | null | undefined;
    const periodStart = typeof ps === 'number' ? ps : ps?.toMillis?.() ?? null;
    const since = new Date(periodStart ?? Date.now() - 31 * 86_400_000);
    const snap = await db().collection('credit_ledger').where('subjectId', '==', sid).where('createdAt', '>=', since).limit(5000).get();
    const agg = aggregateUsage(snap.docs.map(d => ({ actorUid: String(d.get('actorUid') ?? ''), action: String(d.get('action') ?? ''), delta: Number(d.get('delta') ?? 0), status: String(d.get('status') ?? '') })));
    return NextResponse.json({
      org: { id: org.id, name: org.name, planTier: org.planTier },
      pool: { balance: view.balance, monthly: view.monthly, used: view.used, periodStart, periodEnd: view.periodEnd, signatures: view.signatures },
      total: agg.total, byAction: agg.byAction,
      members: members.map(m => {
        const row = agg.byMember.find(r => r.uid === m.uid);
        return { uid: m.uid, name: m.name, email: m.email, role: m.role, limit: m.monthlyCreditLimit ?? null, used: row?.credits ?? 0, actions: row?.actions ?? {} };
      }).sort((a, b) => b.used - a.used),
    });
  } catch (e) { return orgErrorResponse(e); }
}
