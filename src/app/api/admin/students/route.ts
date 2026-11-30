import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase-admin';
import { requireLegalAdmin } from '@/lib/legal/route-helpers';
import type { StudentVerification } from '@/lib/students/verification';

export const dynamic = 'force-dynamic';

// Estudiante verification, manual fallback (D4). Admins only.
//   GET  → pending requests            POST { uid, decision: 'verified' | 'rejected' } → decides one
export async function GET(req: NextRequest) {
  const admin = await requireLegalAdmin(req);
  if (admin instanceof NextResponse) return admin;
  const snap = await db().collection('users').where('studentVerification.status', '==', 'pending_verification').limit(200).get();
  return NextResponse.json({
    pending: snap.docs.map(d => {
      const v = d.get('studentVerification') as StudentVerification;
      return { uid: d.id, name: (d.get('displayName') ?? d.get('name') ?? '') as string, loginEmail: (d.get('email') ?? '') as string, email: v.email, note: v.note ?? '' };
    }),
  });
}

export async function POST(req: NextRequest) {
  const admin = await requireLegalAdmin(req);
  if (admin instanceof NextResponse) return admin;
  const b = (await req.json().catch(() => ({}))) as { uid?: unknown; decision?: unknown };
  if (typeof b.uid !== 'string' || !/^[A-Za-z0-9]{1,128}$/.test(b.uid) || (b.decision !== 'verified' && b.decision !== 'rejected')) {
    return NextResponse.json({ error: 'Solicitud no válida.' }, { status: 400 });
  }
  const ref = db().collection('users').doc(b.uid);
  const snap = await ref.get();
  if (!snap.get('studentVerification')) return NextResponse.json({ error: 'No hay solicitud.' }, { status: 404 });
  await ref.set({ studentVerification: { status: b.decision, method: 'manual', decidedAt: FieldValue.serverTimestamp(), decidedBy: admin } }, { merge: true });
  return NextResponse.json({ ok: true });
}
