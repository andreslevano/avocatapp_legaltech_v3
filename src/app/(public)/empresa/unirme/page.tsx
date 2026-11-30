'use client';

// /empresa/unirme — after sign-up / onboarding for people who join their company instead of paying a
// personal plan, and for paid sign-ups whose email domain belongs to a company in Avocat.
//   · a remembered invite → its page;
//   · companies of their domain → "Solicitar unirme" (verified email; an admin approves);
//   · came from a paid plan (?plan=) → choose: join without a personal plan, or continue to checkout.

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { onAuthStateChanged, sendEmailVerification, type User } from 'firebase/auth';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { Building2, MailCheck } from 'lucide-react';
import { auth, db } from '@/lib/firebase';
import { Button } from '@/components/ui/Button';
import { peekPendingInvite } from '@/lib/orgs/pending-invite';
import { planById, pricingPlanFromParam, type CountryCode } from '@/lib/pricing';

interface Proposal { orgId: string; orgName: string; requested: boolean; needsVerification?: boolean }
interface Me { orgs: { id: string; name: string }[]; proposals: Proposal[] }

function JoinContent() {
  const router = useRouter();
  const params = useSearchParams();
  const paidPlan = pricingPlanFromParam(params?.get('plan') ?? null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [me, setMe] = useState<Me | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const invite = peekPendingInvite();
    if (invite) { router.replace(`/empresa/invitacion/${invite}`); return; }
    if (!auth) { setUser(null); return; }
    return onAuthStateChanged(auth, u => setUser(u));
  }, [router]);

  const load = useCallback(async (u: User, fresh = false) => {
    const res = await fetch('/api/orgs/me', { headers: { Authorization: `Bearer ${await u.getIdToken(fresh)}` } });
    if (res.ok) setMe(await res.json());
  }, []);
  useEffect(() => { if (user) load(user).catch(() => setError('No se pudo cargar.')); }, [user, load]);

  if (user === null) {
    return <Shell><p className="text-body-sm text-text-muted">Entra con tu cuenta para unirte a tu empresa.</p><Button block href="/login">Entrar</Button></Shell>;
  }
  if (!user || !me) return <Shell><p className="text-body-sm text-text-muted">Cargando…</p></Shell>;

  const dropPersonalPlan = async () => {
    if (db) await updateDoc(doc(db, 'users', user.uid), { plan: 'Autoservicio', onboardingComplete: true, updatedAt: serverTimestamp() });
  };
  const request = async (p: Proposal) => {
    setBusy(p.orgId); setError(''); setNotice('');
    try {
      if (paidPlan) await dropPersonalPlan();
      const res = await fetch('/api/orgs/proposals', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken(true)}` },
        body: JSON.stringify({ orgId: p.orgId, action: 'request' }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo enviar la solicitud.');
      setMe(m => m && { ...m, proposals: m.proposals.map(x => (x.orgId === p.orgId ? { ...x, requested: true } : x)) });
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const resend = async () => {
    setBusy('verify'); setError('');
    try { await sendEmailVerification(user); setNotice(`Te hemos enviado un email a ${user.email}. Abre el enlace y vuelve aquí.`); }
    catch { setError('No se pudo enviar el email. Espera un minuto y vuelve a intentarlo.'); }
    finally { setBusy(''); }
  };
  const recheck = async () => {
    setBusy('recheck');
    try { await user.reload(); await load(auth!.currentUser ?? user, true); } finally { setBusy(''); }
  };
  const continuePaid = async () => {
    if (!paidPlan) return;
    setBusy('paid'); setError('');
    try {
      const country = (params?.get('pais') ?? 'es').toUpperCase() as CountryCode;
      const res = await fetch('/api/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ item: paidPlan, country, interval: params?.get('periodo') === 'anual' ? 'annual' : 'monthly' }),
      });
      const d = await res.json().catch(() => ({})) as { url?: string; code?: string };
      if (d.url) { window.location.href = d.url; return; }
      if (d.code === 'student_verification_required') { router.push('/verificacion-estudiante'); return; }
      router.push('/panel');
    } catch { setError('No se pudo abrir el pago.'); setBusy(''); }
  };

  const proposals = me.proposals;
  const anyRequested = proposals.some(p => p.requested);
  return (
    <Shell>
      {me.orgs.length > 0 && (
        <p className="text-body-sm text-text">Ya formas parte de {me.orgs.map(o => o.name).join(', ')}. Cambia de espacio desde tu perfil.</p>
      )}
      {proposals.length === 0 && me.orgs.length === 0 && (
        <>
          <h1 className="text-h3 text-text-heading">Únete a tu empresa</h1>
          <p className="text-body-sm text-text-muted">
            No hay ninguna empresa en Avocat con el dominio de {user.email}. Pide a un administrador de tu empresa que te invite a este email: te llegará un enlace para unirte.
          </p>
        </>
      )}
      {proposals.map(p => (
        <div key={p.orgId} className="space-y-3">
          <h1 className="text-h3 text-text-heading">Únete a {p.orgName}</h1>
          {p.requested ? (
            <p className="text-body-sm text-text">Solicitud enviada. Un administrador de {p.orgName} la revisará; te avisaremos y verás el espacio de la empresa al entrar.</p>
          ) : p.needsVerification ? (
            <>
              <p className="text-body-sm text-text-muted">Tu email es de {p.orgName}. Para pedir unirte, primero verifica que es tuyo.</p>
              <div className="flex flex-wrap gap-2">
                <Button icon={MailCheck} loading={busy === 'verify'} onClick={resend}>Enviar email de verificación</Button>
                <Button variant="secondary" loading={busy === 'recheck'} onClick={recheck}>Ya lo he verificado</Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-body-sm text-text-muted">
                Tu email es de {p.orgName}. Si te unes, tendrás un espacio de empresa aparte (lo paga la empresa); tu espacio personal no cambia. Un administrador aprueba la solicitud.
              </p>
              <Button block loading={busy === p.orgId} onClick={() => request(p)}>
                {paidPlan ? `Unirme a ${p.orgName} sin plan personal` : `Solicitar unirme a ${p.orgName}`}
              </Button>
            </>
          )}
        </div>
      ))}
      {paidPlan && !anyRequested && (
        <Button variant="secondary" block loading={busy === 'paid'} onClick={continuePaid}>Continuar con mi plan {planById(paidPlan).name}</Button>
      )}
      {notice && <p role="status" className="text-body-sm text-success-text">{notice}</p>}
      {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
      {(!paidPlan || anyRequested) && <Link href="/panel" className="block text-center text-body-sm text-accent-text underline">Ir a Avocat</Link>}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-[70vh] flex items-center justify-center px-4 py-16 bg-bg">
      <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 md:p-8 space-y-4">
        <Building2 size={28} aria-hidden className="text-accent-text" />
        {children}
      </div>
    </main>
  );
}

export default function JoinPage() {
  return <Suspense fallback={null}><JoinContent /></Suspense>;
}
