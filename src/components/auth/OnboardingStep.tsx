'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import { peekPendingInvite } from '@/lib/orgs/pending-invite';
import PlanCards from '@/components/auth/PlanCards';
import { planById, type PricingPlanId } from '@/lib/pricing';
import { Button } from '@/components/ui/Button';
import { PLAN_DASHBOARDS } from '@/lib/plans';

interface OnboardingStepProps {
  uid: string;
  displayName: string;
  /** "Cambiar plan" from the profile: never offer to drop the personal plan for a company here. */
  changingPlan?: boolean;
}

export default function OnboardingStep({ uid, displayName, changingPlan = false }: OnboardingStepProps) {
  const [plan, setPlan] = useState<PricingPlanId | ''>('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();
  // Joining a company (invite opened before signing up, or an org with their email domain).
  const [join, setJoin] = useState<{ invite: string | null; orgs: { orgId: string; orgName: string }[] }>({ invite: null, orgs: [] });
  useEffect(() => {
    if (changingPlan) return;
    const invite = peekPendingInvite();
    setJoin(j => ({ ...j, invite }));
    (async () => {
      const u = auth?.currentUser;
      if (!u) return;
      const r = await fetch('/api/orgs/me', { headers: { Authorization: `Bearer ${await u.getIdToken()}` } });
      if (!r.ok) return;
      const orgs = ((await r.json()).proposals ?? []) as { orgId: string; orgName: string }[];
      setJoin(j => ({ ...j, orgs }));
    })().catch(() => undefined);
  }, [changingPlan]);

  /** No personal plan to pay: the account starts as Particular (free); the company pays its space. */
  const joinCompany = async () => {
    setError(''); setIsLoading(true);
    try {
      if (db) await updateDoc(doc(db, 'users', uid), { plan: 'Autoservicio', onboardingComplete: true, updatedAt: serverTimestamp() });
      router.push(join.invite ? `/empresa/invitacion/${join.invite}` : '/empresa/unirme');
    } catch {
      setError('No se pudo continuar. Intenta de nuevo.');
      setIsLoading(false);
    }
  };
  const joinName = join.orgs[0]?.orgName;

  const handleConfirm = async () => {
    if (!plan) return setError('Selecciona un plan para continuar.');
    setError('');
    setIsLoading(true);

    try {
      if (db) {
        await updateDoc(doc(db, 'users', uid), {
          plan: planById(plan).stored,
          onboardingComplete: true,
          updatedAt: serverTimestamp(),
        });
      }
      router.push(PLAN_DASHBOARDS[planById(plan).stored]);
    } catch (err) {
      console.error('Error saving plan:', err);
      setError('Error al guardar el plan. Intenta de nuevo.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center px-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <p className="text-accent-text font-sans font-medium text-small mb-2">Bienvenido, {displayName}</p>
          <h1 className="font-display text-h2 text-text">¿Cómo usarás Avocat?</h1>
          <p className="text-small text-text-muted mt-2">
            Elige el plan que mejor se adapte a ti. Podrás cambiarlo más adelante.
          </p>
        </div>

        <div className="space-y-4">
          {(join.invite || joinName) && (
            <div className="rounded-lg border border-accent-border bg-accent-subtle px-4 py-3 space-y-2">
              <p className="text-small font-medium text-text-heading">{joinName ? `Únete a ${joinName}` : 'Tienes una invitación de tu empresa'}</p>
              <p className="text-small text-text-muted">No necesitas elegir plan ni pagar: el uso en el espacio de la empresa lo paga la empresa.</p>
              <Button variant="accent" size="md" fullWidth loading={isLoading} onClick={joinCompany}>
                {joinName ? `Unirme a ${joinName}` : 'Ver la invitación'}
              </Button>
            </div>
          )}
          <PlanCards selected={plan} onChange={setPlan} country="ES" interval="monthly" includeEmpresa={false} />

          {error && (
            <p className="text-small text-danger-text">{error}</p>
          )}

          <Button
            variant="accent"
            size="lg"
            fullWidth
            loading={isLoading}
            onClick={handleConfirm}
            disabled={!plan}
          >
            {isLoading ? 'Guardando...' : 'Continuar'}
          </Button>
          {!changingPlan && !join.invite && !joinName && (
            <p className="text-small text-text-muted text-center">
              ¿Tu empresa ya usa Avocat? <button type="button" onClick={joinCompany} className="text-accent-text underline">Únete sin elegir plan</button>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
