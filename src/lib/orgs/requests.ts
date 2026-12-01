// "Pasar a Empresa": a person asks to turn their account into an Empresa; an Avocat admin approves
// (D9, until EMPRESA_SELF_SERVICE + Stripe). Approving provisions the org with them as owner.
//   org_requests/{id} — server-only (rules: catch-all deny)

import { FieldValue } from 'firebase-admin/firestore';
import { db } from '@/lib/firebase-admin';
import { emailConfigured, sendEmail } from '@/lib/email';
import { esc, layout } from '@/lib/data-requests/emails';
import { planById } from '@/lib/pricing';
import { authAdmin } from '@/lib/firebase-admin';
import { cleanDomains, domainOf, extraSeatsFor, isPublicDomain, tierDefaults, TIER_PLAN, type OrgTier } from './core';
import { OrgError, provisionOrg } from './server';
import type { OrgRequestInput } from './request-core';

const requests = () => db().collection('org_requests');
const appUrl = () => (process.env.NEXT_PUBLIC_APP_URL ?? 'https://avocatapp.com').replace(/\/+$/, '');
const salesInbox = () => process.env.ORG_REQUESTS_EMAIL || process.env.EMAIL_USER || '';

export interface OrgRequestView {
  id: string; status: 'pending' | 'approved' | 'rejected'; name: string; legalName: string; taxId: string;
  planTier: OrgTier; members: number; note: string; domain: string | null; orgId: string | null;
  email: string; requesterName: string | null; createdAt: number | null; decisionNote: string | null;
}

const toMs = (v: unknown) => (v && typeof (v as { toMillis?: () => number }).toMillis === 'function' ? (v as { toMillis: () => number }).toMillis() : null);
const view = (id: string, d: FirebaseFirestore.DocumentData): OrgRequestView => ({
  id, status: d.status, name: d.name, legalName: d.legalName, taxId: d.taxId, planTier: d.planTier, members: d.members,
  note: d.note ?? '', domain: d.domain ?? null, orgId: d.orgId ?? null, email: d.email, requesterName: d.requesterName ?? null,
  createdAt: toMs(d.createdAt), decisionNote: d.decisionNote ?? null,
});

export async function latestRequestFor(uid: string): Promise<OrgRequestView | null> {
  const s = await requests().where('uid', '==', uid).get();
  const rows = s.docs.map(d => view(d.id, d.data())).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return rows[0] ?? null;
}

export async function createOrgRequest(who: { uid: string; email?: string | null; name: string | null; plan: string | null }, input: OrgRequestInput) {
  if (who.plan === 'Estudiantes') throw new OrgError('forbidden', 'El plan Estudiante es solo para uso académico.', 403);
  const prev = await latestRequestFor(who.uid);
  if (prev?.status === 'pending') throw new OrgError('already_pending', 'Ya tienes una solicitud en revisión.', 409);
  const ref = requests().doc();
  await ref.set({
    uid: who.uid, email: (who.email ?? '').toLowerCase(), requesterName: who.name, personalPlan: who.plan,
    ...input, status: 'pending', orgId: null, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  const to = salesInbox();
  if (emailConfigured() && to) {
    const subject = `Solicitud de Empresa: ${input.name} (${planById(TIER_PLAN[input.planTier]).name}, ${input.members} personas)`;
    const lines = [`${who.name || who.email} quiere pasar a Empresa.`, `Empresa: ${input.name} · ${input.legalName} · ${input.taxId}`,
      `Plan: ${planById(TIER_PLAN[input.planTier]).name} · ${input.members} personas · dominio ${input.domain ?? '—'}`, input.note ? `Nota: ${input.note}` : ''].filter(Boolean);
    await sendEmail(to, { subject, text: [...lines, '', `Revisar: ${appUrl()}/admin/empresas`].join('\n'),
      html: layout(lines.map(esc), { href: `${appUrl()}/admin/empresas`, label: 'Revisar solicitud' }, 'Solicitudes de Empresa en Avocat.'),
      ...(who.email ? { replyTo: who.email } : {}) }).catch(e => console.warn('[org-requests] sales email', (e as Error).message));
  }
  return (await latestRequestFor(who.uid))!;
}

/** The org domain Avocat proposes: the owner's email domain (never a public mailbox). */
export const suggestedDomain = (email: string) => { const d = domainOf(email); return d && !isPublicDomain(d) ? d : null; };

/**
 * Pending requests, with the domain to propose (from the requester's email, verified or not) and whether
 * that email is verified right now — the admin's approval stands in for the verification when it isn't.
 */
export async function pendingRequests(): Promise<(OrgRequestView & { suggestedDomain: string | null; emailVerified: boolean })[]> {
  const s = await requests().where('status', '==', 'pending').get();
  const rows = s.docs.map(d => ({ ...view(d.id, d.data()), uid: String(d.get('uid')) })).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  return Promise.all(rows.map(async ({ uid, ...r }) => {
    const u = await authAdmin().getUser(uid).catch(() => null);
    return { ...r, suggestedDomain: r.domain ?? suggestedDomain(r.email), emailVerified: u?.emailVerified === true };
  }));
}

/**
 * Avocat admin decision. Approve → org provisioned (manual billing, owner = requester, their domain,
 * extra seats for the people they declared up to the tier max), org space opened for them.
 */
export async function decideOrgRequest(id: string, adminUid: string, d: { approve: boolean; planTier?: unknown; extraSeats?: unknown; templates?: unknown; monthlyCredits?: unknown; note?: unknown; domain?: unknown }) {
  const ref = requests().doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.get('status') !== 'pending') throw new OrgError('not_found', 'Esta solicitud ya no está pendiente.', 404);
  const r = view(snap.id, snap.data()!);
  const note = typeof d.note === 'string' ? d.note.trim().slice(0, 500) : null;
  if (!d.approve) {
    await ref.update({ status: 'rejected', decidedBy: adminUid, decidedAt: FieldValue.serverTimestamp(), decisionNote: note });
    await notify(r, false, note);
    return { status: 'rejected' as const, orgId: null };
  }
  const planTier = (['EmpresaInicial', 'EmpresaNegocio', 'EmpresaMedida'].includes(String(d.planTier)) ? d.planTier : r.planTier) as OrgTier;
  const defaults = tierDefaults(planTier);
  const wanted = extraSeatsFor(defaults, Math.min(r.members, defaults.seatsMax ?? r.members)) ?? 0;
  const extraSeats = d.extraSeats !== undefined && Number.isFinite(Number(d.extraSeats)) ? Math.max(0, Math.floor(Number(d.extraSeats))) : wanted;
  // The domain: what the Avocat admin confirmed (default: the owner's email domain). '' = none.
  const typed = typeof d.domain === 'string' ? d.domain : (r.domain ?? suggestedDomain(r.email) ?? '');
  const { domains, rejected } = cleanDomains(typed.trim() ? [typed] : []);
  if (rejected.length) throw new OrgError('invalid_domain', `Dominio no válido o público: ${rejected.join(', ')}`);
  const p = await provisionOrg({
    name: r.name, legalName: r.legalName, taxId: r.taxId, country: 'ES', planTier, ownerEmail: r.email,
    domains, extraSeats,
    monthlyCredits: planTier === 'EmpresaMedida' && Number(d.monthlyCredits) > 0 ? Math.floor(Number(d.monthlyCredits)) : null,
    templates: d.templates === 'mobilityforwork' ? { nda: 'mobilityforwork' } : undefined,
  }, adminUid);
  await Promise.all([
    ref.update({ status: 'approved', orgId: p.orgId, planTier, decidedBy: adminUid, decidedAt: FieldValue.serverTimestamp(), decisionNote: note }),
    db().collection('users').doc(p.owner.uid).set({ activeSpace: { kind: 'org', orgId: p.orgId } }, { merge: true }),
  ]);
  await notify({ ...r, orgId: p.orgId }, true, note);
  return { status: 'approved' as const, orgId: p.orgId };
}

async function notify(r: OrgRequestView, approved: boolean, note: string | null) {
  if (!emailConfigured() || !r.email) return;
  const msg = approved
    ? { subject: `${r.name} ya está en Avocat`, lines: [`Hemos creado la empresa ${r.name} y tú eres su propietario.`, 'Entra en Avocat: verás el espacio de la empresa. Desde Usuarios y accesos puedes invitar a tu equipo; quien tenga un email de vuestro dominio podrá pedir unirse.', 'Tu espacio personal y tu plan siguen igual. Si ya no necesitas tu plan personal, puedes cancelarlo desde tu perfil.'], cta: 'Abrir Avocat' }
    : { subject: `Tu solicitud de Empresa (${r.name})`, lines: ['Hemos revisado tu solicitud para pasar a Empresa y por ahora no podemos activarla.', note ?? 'Responde a este email y lo vemos contigo.'], cta: 'Hablar con nosotros' };
  await sendEmail(r.email, {
    subject: msg.subject, text: [...msg.lines, '', appUrl()].join('\n'),
    html: layout(msg.lines.map(esc), { href: approved ? `${appUrl()}/empresa/usuarios` : `${appUrl()}/contacto?motivo=empresa`, label: msg.cta }, 'Avocat · Empresa'),
  }).catch(e => console.warn('[org-requests] requester email', (e as Error).message));
}
