import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase-admin';
import { requireCaller } from '@/lib/data-requests/server';
import { decideVerification, parseDomains, type StudentVerification } from '@/lib/students/verification';

export const dynamic = 'force-dynamic';

// Estudiante plan (D4). GET → the caller's verification. POST { universityEmail?, note? } → verifies at
// once when the login email is a verified university address; otherwise files it for manual review.
// users.studentVerification is server-only (firestore.rules).
export async function GET(req: NextRequest) {
  const caller = await requireCaller(req);
  if (caller instanceof NextResponse) return caller;
  const v = (await db().collection('users').doc(caller.uid).get()).get('studentVerification') as StudentVerification | undefined;
  return NextResponse.json({ verification: v ? { status: v.status, method: v.method, email: v.email } : null });
}

export async function POST(req: NextRequest) {
  const caller = await requireCaller(req);
  if (caller instanceof NextResponse) return caller;
  const b = (await req.json().catch(() => ({}))) as { universityEmail?: unknown; note?: unknown };
  const typed = typeof b.universityEmail === 'string' ? b.universityEmail.slice(0, 200) : null;
  if (typed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) return NextResponse.json({ error: 'Email no válido.' }, { status: 400 });
  const ref = db().collection('users').doc(caller.uid);
  const current = (await ref.get()).get('studentVerification') as StudentVerification | undefined;
  if (current?.status === 'rejected' && !typed) return NextResponse.json({ verification: { status: current.status, method: current.method, email: current.email } });
  const next = decideVerification({
    loginEmail: caller.email, loginEmailVerified: caller.emailVerified, universityEmail: typed,
    note: typeof b.note === 'string' ? b.note : null, current, extraDomains: parseDomains(process.env.STUDENT_EMAIL_DOMAINS),
  });
  if (current?.status !== 'verified') {
    await ref.set({
      studentVerification: {
        ...next, requestedAt: FieldValue.serverTimestamp(),
        ...(next.status === 'verified' ? { decidedAt: FieldValue.serverTimestamp(), decidedBy: 'email_domain' } : {}),
      },
    }, { merge: true });
  }
  return NextResponse.json({ verification: { status: next.status, method: next.method, email: next.email } });
}
