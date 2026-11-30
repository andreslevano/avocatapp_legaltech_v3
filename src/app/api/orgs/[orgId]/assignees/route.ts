// POST /api/orgs/{orgId}/assignees { caseId, assignees: uid[] } — who works on an Empresa case (owner/
// admin). Members with scope 'assigned' see only their cases: the list is copied to the case's documents,
// contracts and signature requests (rules read `assignees` on each record; clients can't write it).
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase-admin';
import { orgOwnerKey } from '@/lib/orgs/core';
import { listMembers, OrgError, orgErrorResponse, requireManager } from '@/lib/orgs/server';
import { jsonBody, orgCaller } from '@/lib/orgs/route';

export async function POST(req: NextRequest, { params }: { params: { orgId: string } }) {
  const c = await orgCaller(req);
  if (c instanceof NextResponse) return c;
  try {
    const { org } = await requireManager(params.orgId, c.uid);
    const b = await jsonBody(req);
    const caseId = typeof b.caseId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(b.caseId) ? b.caseId : '';
    if (!caseId || !Array.isArray(b.assignees)) throw new OrgError('invalid', 'Petición no válida.');
    const active = new Set((await listMembers(org.id)).filter(m => m.status === 'active').map(m => m.uid));
    const assignees = [...new Set(b.assignees.filter((u): u is string => typeof u === 'string'))];
    if (assignees.length > 50 || assignees.some(u => !active.has(u))) throw new OrgError('invalid', 'Solo puedes asignar usuarios activos de la empresa.');

    const caseRef = db().collection('cases').doc(caseId);
    const cs = await caseRef.get();
    if (!cs.exists || cs.get('userId') !== orgOwnerKey(org.id)) throw new OrgError('not_found', 'Caso no encontrado.', 404);

    const key = orgOwnerKey(org.id);
    const related = await Promise.all(['documents', 'contracts', 'signature_requests'].map(col =>
      db().collection(col).where('userId', '==', key).where('caseId', '==', caseId).get()));
    const refs = [caseRef, ...related.flatMap(s => s.docs.map(d => d.ref))];
    for (let i = 0; i < refs.length; i += 450) {
      const batch = db().batch();
      for (const r of refs.slice(i, i + 450)) batch.update(r, { assignees, ...(r === caseRef ? { updatedAt: FieldValue.serverTimestamp() } : {}) });
      await batch.commit();
    }
    return NextResponse.json({ ok: true, assignees, updated: refs.length });
  } catch (e) { return orgErrorResponse(e); }
}
