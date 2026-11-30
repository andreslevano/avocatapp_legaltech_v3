// Phase 4 — external portal (server, Admin SDK). Externals review, comment and sign what an Empresa shares
// with them; they never generate, never spend credits and never take a seat.
//
//   org_externals/{id}        { orgId, email, name, relationship, role, status, uid, clientId, … }  server-only
//   documents / negotiations  .sharedWithEmails[]  (server-only field)
//   document_comments/{id}    { documentId, orgId, by: 'external' | 'member', authorEmail, authorName, text }  server-only
//
// Access is by VERIFIED email: the portal (/compartido) and its routes check that the caller's verified
// email is an active external of the record's org AND is in the record's share list.

import { FieldValue } from 'firebase-admin/firestore';
import { authAdmin, db } from '@/lib/firebase-admin';
import { emailConfigured, sendEmail } from '@/lib/email';
import { esc, layout } from '@/lib/data-requests/emails';
import { newToken } from '@/lib/data-requests/token';
import { recipientKey } from '@/lib/signatures/recipients';
import { canManage, canWrite, orgOwnerKey, recordAllowed } from './core';
import {
  awaitingNegotiation, awaitingSignature, cleanExternal, externalsCheck, isCommentText, relationshipLabel, sharedVisible,
  type External, type ExternalRole, type Relationship,
} from './externals-core';
import { getMember, getOrg, OrgError } from './server';

const externals = () => db().collection('org_externals');
const comments = () => db().collection('document_comments');
const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL ?? 'https://avocatapp.com').replace(/\/+$/, '');
export const portalUrl = () => `${appUrl()}/compartido`;

const toExternal = (id: string, d: FirebaseFirestore.DocumentData): External & { orgId: string } => ({
  id, orgId: String(d.orgId), email: String(d.email), name: d.name ?? null, relationship: d.relationship, role: d.role,
  status: d.status === 'active' ? 'active' : 'removed', uid: d.uid ?? null, clientId: d.clientId ?? null,
});

async function memberOf(orgId: string, uid: string, need: 'write' | 'manage') {
  const [org, me] = await Promise.all([getOrg(orgId), getMember(orgId, uid)]);
  if (!org || !me || !(need === 'manage' ? canManage(me) : canWrite(me))) {
    throw new OrgError('forbidden', need === 'manage' ? 'Solo los administradores de la empresa gestionan los externos.' : 'Tu rol en la empresa es de solo lectura.', 403);
  }
  return { org, me };
}

// ── Management (org members) ─────────────────────────────────────────────────

export async function listExternals(orgId: string, uid: string) {
  const { org } = await memberOf(orgId, uid, 'write');
  const s = await externals().where('orgId', '==', orgId).get();
  const rows = s.docs.map(d => toExternal(d.id, d.data())).filter(e => e.status === 'active');
  return { externals: rows, limit: org.externalsLimit, labels: org.labels ?? {} };
}

export async function addExternal(orgId: string, actor: { uid: string; email?: string | null }, input: Record<string, unknown>) {
  const { org } = await memberOf(orgId, actor.uid, 'manage');
  const v = cleanExternal(input);
  if (!v.ok) throw new OrgError('invalid', v.error);
  const existing = (await externals().where('orgId', '==', orgId).get()).docs.map(d => toExternal(d.id, d.data()));
  if (existing.some(e => e.status === 'active' && e.email === v.value.email)) throw new OrgError('already_external', 'Esa persona ya tiene acceso al portal.', 409);
  const check = externalsCheck(org.externalsLimit, existing.filter(e => e.status === 'active').length);
  if (!check.ok) throw new OrgError('externals_limit', `Tu plan incluye ${check.limit} externos. Quita alguno o habla con ventas para ampliarlo.`, 409);
  if (v.value.clientId) {
    const c = await db().collection('clients').doc(v.value.clientId).get();
    if (!c.exists || c.get('userId') !== orgOwnerKey(orgId)) throw new OrgError('not_found', 'Cliente no encontrado.', 404);
  }
  const account = await authAdmin().getUserByEmail(v.value.email).catch(() => null);
  const ref = externals().doc();
  await ref.set({
    orgId, ...v.value, status: 'active', uid: account?.emailVerified ? account.uid : null,
    invitedBy: actor.uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  if (emailConfigured()) {
    const subject = `${org.name} comparte documentos contigo en Avocat`;
    const lines = [
      `${org.name} te ha dado acceso a su portal en Avocat como ${relationshipLabel(org, v.value.relationship).toLowerCase()}.`,
      `Allí verás lo que te compartan${v.value.role === 'signer' ? ' y lo que tengas pendiente de firmar' : ''}, y podrás dejar comentarios. Es gratis: entra o crea tu cuenta con este email.`,
    ];
    await sendEmail(v.value.email, { subject, text: [...lines, '', portalUrl()].join('\n'), html: layout(lines.map(esc), { href: portalUrl(), label: 'Abrir el portal' }, 'Si no esperabas este mensaje, ignóralo.'), ...(actor.email ? { replyTo: actor.email } : {}) })
      .catch(e => console.warn('[externals] invite email', (e as Error).message));
  }
  return toExternal(ref.id, (await ref.get()).data()!);
}

export async function updateExternal(orgId: string, uid: string, id: string, patch: { role?: unknown; relationship?: unknown; name?: unknown }) {
  await memberOf(orgId, uid, 'manage');
  const ref = externals().doc(id);
  const s = await ref.get();
  if (!s.exists || s.get('orgId') !== orgId || s.get('status') !== 'active') throw new OrgError('not_found', 'Externo no encontrado.', 404);
  const set: Record<string, unknown> = {};
  if (patch.role === 'viewer' || patch.role === 'signer') set.role = patch.role as ExternalRole;
  if (['client', 'partner', 'provider'].includes(String(patch.relationship))) set.relationship = patch.relationship as Relationship;
  if (typeof patch.name === 'string') set.name = patch.name.trim().slice(0, 120) || null;
  await ref.update({ ...set, updatedAt: FieldValue.serverTimestamp() });
}

/** Removes access: status removed + their email out of every share list of the org. */
export async function removeExternal(orgId: string, uid: string, id: string) {
  await memberOf(orgId, uid, 'manage');
  const ref = externals().doc(id);
  const s = await ref.get();
  if (!s.exists || s.get('orgId') !== orgId) throw new OrgError('not_found', 'Externo no encontrado.', 404);
  const email = String(s.get('email'));
  const [docs, negs] = await Promise.all([
    db().collection('documents').where('sharedWithEmails', 'array-contains', email).get(),
    db().collection('negotiations').where('sharedWithEmails', 'array-contains', email).get(),
  ]);
  const refs = [...docs.docs, ...negs.docs].filter(d => d.get('orgId') === orgId).map(d => d.ref);
  for (let i = 0; i < refs.length; i += 450) {
    const b = db().batch();
    refs.slice(i, i + 450).forEach(r => b.update(r, { sharedWithEmails: FieldValue.arrayRemove(email) }));
    await b.commit();
  }
  await ref.update({ status: 'removed', removedAt: FieldValue.serverTimestamp(), removedBy: uid });
}

/** Who a record is shared with (for the share dialog). */
export async function shareState(orgId: string, uid: string, kind: 'document' | 'negotiation', id: string) {
  const { me } = await memberOf(orgId, uid, 'write');
  const snap = await db().collection(kind === 'document' ? 'documents' : 'negotiations').doc(id).get();
  if (!snap.exists || !recordAllowed({ space: { kind: 'org', orgId }, ownerKey: orgOwnerKey(orgId), uid, member: me }, snap.data())) throw new OrgError('not_found', 'No encontrado.', 404);
  return { emails: (snap.get('sharedWithEmails') as string[] | undefined) ?? [] };
}

/**
 * Sets who sees a document / negotiation (replace). Only active externals of the org; newly added ones
 * get an email (and a bell notice if they have an account).
 */
export async function shareRecord(orgId: string, actor: { uid: string; email?: string | null }, kind: 'document' | 'negotiation', id: string, externalIds: unknown) {
  const { org, me } = await memberOf(orgId, actor.uid, 'write');
  const ref = db().collection(kind === 'document' ? 'documents' : 'negotiations').doc(id);
  const snap = await ref.get();
  if (!snap.exists || !recordAllowed({ space: { kind: 'org', orgId }, ownerKey: orgOwnerKey(orgId), uid: actor.uid, member: me }, snap.data(), 'write')) {
    throw new OrgError('not_found', 'No encontrado.', 404);
  }
  const ids = Array.isArray(externalIds) ? externalIds.filter((x): x is string => typeof x === 'string').slice(0, 100) : [];
  const all = (await externals().where('orgId', '==', orgId).get()).docs.map(d => toExternal(d.id, d.data())).filter(e => e.status === 'active');
  const chosen = all.filter(e => ids.includes(e.id));
  const emails = [...new Set(chosen.map(e => e.email))];
  const before = new Set((snap.get('sharedWithEmails') as string[] | undefined) ?? []);
  await ref.update({ sharedWithEmails: emails, sharedAt: FieldValue.serverTimestamp() });
  const title = String(snap.get(kind === 'document' ? 'name' : 'title') ?? 'Documento');
  for (const e of chosen.filter(x => !before.has(x.email))) {
    if (e.uid) {
      await db().collection('notifications').add({
        userId: e.uid, type: 'shared', title: `${org.name} te ha compartido «${title}»`, body: 'Ábrelo en Compartido conmigo.',
        url: '/compartido', dueDate: new Date().toISOString().slice(0, 10), severity: 'low', readAt: null, emailed: true, createdAt: new Date().toISOString(),
      }).catch(() => undefined);
    }
    if (emailConfigured()) {
      const lines = [`${org.name} te ha compartido «${title}» en Avocat.`, 'Puedes revisarlo y dejar comentarios en tu portal.'];
      await sendEmail(e.email, { subject: `${org.name} te ha compartido «${title}»`, text: [...lines, '', portalUrl()].join('\n'), html: layout(lines.map(esc), { href: portalUrl(), label: 'Ver lo compartido' }, 'Recibes este email porque una empresa te dio acceso a su portal en Avocat.'), ...(actor.email ? { replyTo: actor.email } : {}) })
        .catch(err => console.warn('[externals] share email', (err as Error).message));
    }
  }
  return { emails };
}

// ── Portal (externals) ───────────────────────────────────────────────────────

export interface PortalCaller { uid: string; email?: string | null; emailVerified: boolean; name?: string | null }

/** Active external records of this person (verified email), linking their account on first visit. */
async function myExternals(who: PortalCaller) {
  if (!who.emailVerified || !who.email) return [];
  const s = await externals().where('email', '==', who.email.toLowerCase()).get();
  const rows = s.docs.map(d => ({ ref: d.ref, ...toExternal(d.id, d.data()) })).filter(e => e.status === 'active');
  await Promise.all(rows.filter(e => e.uid !== who.uid).map(e => e.ref.update({ uid: who.uid, linkedAt: FieldValue.serverTimestamp() }).catch(() => undefined)));
  return rows;
}

const iso = (v: unknown) => (v && typeof (v as { toDate?: () => Date }).toDate === 'function' ? (v as { toDate: () => Date }).toDate().toISOString() : typeof v === 'string' ? v : null);

/** Everything shared with the caller, grouped by organisation. Never personal data, never other orgs'. */
export async function portalView(who: PortalCaller) {
  const mine = await myExternals(who);
  if (!mine.length) return { orgs: [], verified: who.emailVerified };
  const email = who.email!.toLowerCase();
  const orgIds = new Set(mine.map(e => e.orgId));
  const [docs, negsShared, negsTurn, ...sigs] = await Promise.all([
    db().collection('documents').where('sharedWithEmails', 'array-contains', email).limit(500).get(),
    db().collection('negotiations').where('sharedWithEmails', 'array-contains', email).limit(200).get(),
    db().collection('negotiations').where('counterparty.email', '==', email).limit(200).get(),
    ...[...orgIds].map(id => db().collection('signature_requests').where('orgId', '==', id).limit(300).get()),
  ]);
  const orgs = await Promise.all([...orgIds].map(async orgId => {
    const org = await getOrg(orgId);
    const ext = mine.find(e => e.orgId === orgId)!;
    const visible = (d: FirebaseFirestore.QueryDocumentSnapshot) => d.get('orgId') === orgId && sharedVisible(d.data(), who, orgIds);
    const negs = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
    for (const d of negsShared.docs) if (visible(d)) negs.set(d.id, d);
    for (const d of negsTurn.docs) if (d.get('orgId') === orgId) negs.set(d.id, d);
    const sigSnap = sigs[[...orgIds].indexOf(orgId)];
    return {
      orgId, orgName: org?.name ?? 'Empresa', relationship: relationshipLabel(org, ext.relationship), role: ext.role,
      documents: docs.docs.filter(visible).map(d => ({ id: d.id, name: String(d.get('name') ?? 'Documento'), type: String(d.get('type') ?? ''), sharedAt: iso(d.get('sharedAt')) ?? iso(d.get('createdAt')), status: d.get('status') ?? null })),
      negotiations: [...negs.values()].map(d => ({ id: d.id, title: String(d.get('title') ?? 'NDA'), status: String(d.get('status')), yourTurn: awaitingNegotiation(d.data(), email) })),
      signatures: ext.role === 'signer'
        ? sigSnap.docs.filter(d => awaitingSignature(d.data(), email)).map(d => ({ id: d.id, title: String(d.get('subject') ?? 'Documento').replace(/^Firma solicitada:\s*/i, '') }))
        : [],
    };
  }));
  return { orgs, verified: true };
}

async function sharedDocFor(who: PortalCaller, docId: string) {
  const mine = await myExternals(who);
  const snap = await db().collection('documents').doc(docId).get();
  if (!snap.exists || !sharedVisible(snap.data(), who, new Set(mine.map(e => e.orgId)))) throw new OrgError('not_found', 'Documento no encontrado.', 404);
  return snap;
}

export async function portalDocument(who: PortalCaller, docId: string) {
  const s = await sharedDocFor(who, docId);
  return { name: String(s.get('name') ?? 'Documento'), url: (s.get('pdfDownloadUrl') as string | undefined) ?? (s.get('downloadUrl') as string), wordUrl: s.get('pdfDownloadUrl') ? s.get('downloadUrl') as string : null };
}

// ── Comments (externals comment; members read and reply) ─────────────────────

export async function listComments(documentId: string) {
  const s = await comments().where('documentId', '==', documentId).get();
  return s.docs.map(d => ({ id: d.id, by: d.get('by') as 'external' | 'member', author: String(d.get('authorName') || d.get('authorEmail')), text: String(d.get('text')), at: iso(d.get('createdAt')) }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export async function portalComments(who: PortalCaller, docId: string) {
  await sharedDocFor(who, docId);
  return listComments(docId);
}

export async function addPortalComment(who: PortalCaller, docId: string, text: unknown) {
  if (!isCommentText(text)) throw new OrgError('invalid', 'Escribe un comentario (máximo 2.000 caracteres).');
  const s = await sharedDocFor(who, docId);
  const orgId = String(s.get('orgId'));
  await comments().add({ documentId: docId, orgId, by: 'external', authorEmail: who.email!.toLowerCase(), authorName: who.name ?? null, text: text.trim(), createdAt: FieldValue.serverTimestamp() });
  const to = (s.get('createdBy') as string | undefined) ?? null;
  if (to) {
    await db().collection('notifications').add({
      userId: to, orgId, type: 'doc_comment', title: `${who.name || who.email} ha comentado «${String(s.get('name') ?? 'Documento')}»`,
      body: text.trim().slice(0, 240), url: `/documents?docId=${docId}`, dueDate: new Date().toISOString().slice(0, 10), severity: 'low',
      readAt: null, emailed: false, createdAt: new Date().toISOString(),
    }).catch(() => undefined);
  }
}

/** Members of the document's org (read) see the thread and can reply. */
export async function memberComments(orgId: string, uid: string, docId: string, reply?: unknown) {
  const me = await getMember(orgId, uid);
  const snap = await db().collection('documents').doc(docId).get();
  if (!me || !snap.exists || !recordAllowed({ space: { kind: 'org', orgId }, ownerKey: orgOwnerKey(orgId), uid, member: me }, snap.data())) throw new OrgError('not_found', 'No encontrado.', 404);
  if (reply !== undefined) {
    if (!canWrite(me)) throw new OrgError('forbidden', 'Tu rol en la empresa es de solo lectura.', 403);
    if (!isCommentText(reply)) throw new OrgError('invalid', 'Escribe un comentario (máximo 2.000 caracteres).');
    await comments().add({ documentId: docId, orgId, by: 'member', authorEmail: me.email, authorName: me.name ?? null, text: reply.trim(), createdAt: FieldValue.serverTimestamp() });
  }
  return { comments: await listComments(docId), sharedWith: (snap.get('sharedWithEmails') as string[] | undefined) ?? [] };
}

// ── Opening a signature / negotiation from the portal (fresh link, verified email) ──

export async function portalSigningLink(who: PortalCaller, requestId: string): Promise<string> {
  const mine = await myExternals(who);
  const snap = await db().collection('signature_requests').doc(requestId).get();
  const email = (who.email ?? '').toLowerCase();
  const ext = mine.find(e => e.orgId === snap.get('orgId'));
  if (!snap.exists || !ext || ext.role !== 'signer' || !awaitingSignature(snap.data()!, email)) throw new OrgError('not_found', 'No hay nada pendiente de firmar.', 404);
  if (snap.get('provider') !== 'yousign') throw new OrgError('unsupported', 'Firma desde el email que te envió DocuSign.', 409);
  const c = (snap.get('recipients') as { role: string; email: string; recipientId?: number; routingOrder?: number }[]).find(x => x.role === 'signer' && x.email.toLowerCase() === email)!;
  const { token, tokenHash } = newToken();
  await db().collection('signature_invites').doc(tokenHash).set({
    requestId, userId: snap.get('userId'), recipientKey: recipientKey(c as never), email, createdAt: new Date().toISOString(), via: 'portal',
  });
  return `${appUrl()}/firma/${token}`;
}

export async function portalNegotiationLink(who: PortalCaller, negotiationId: string): Promise<string> {
  const mine = await myExternals(who);
  const ref = db().collection('negotiations').doc(negotiationId);
  const snap = await ref.get();
  const email = (who.email ?? '').toLowerCase();
  if (!snap.exists || !mine.some(e => e.orgId === snap.get('orgId')) || (snap.get('counterparty.email') ?? '').toLowerCase() !== email) {
    throw new OrgError('not_found', 'Negociación no encontrada.', 404);
  }
  if (!['en_revision', 'cambios_propuestos', 'acordado'].includes(String(snap.get('status')))) throw new OrgError('closed', 'Esta negociación ya no está abierta.', 409);
  const { token, tokenHash } = newToken();
  await ref.update({ tokenHashes: FieldValue.arrayUnion(tokenHash) });
  return `${appUrl()}/negociacion/${token}`;
}
