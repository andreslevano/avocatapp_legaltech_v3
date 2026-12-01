'use client';

// /empresa/nueva — "Pasar a Empresa": a person (typically an Abogado) asks Avocat to create their company.
// Until the Empresa self-service checkout (EMPRESA_SELF_SERVICE + Stripe), an Avocat admin approves in
// /admin/empresas; the org is created with them as owner and their email domain, and they get an email.
// Works signed out (from /precios): explains, and comes back here after login / sign-up.

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { Building2 } from 'lucide-react';
import { auth } from '@/lib/firebase';
import { Button } from '@/components/ui/Button';
import { domainOf, isPublicDomain, TIER_PLAN, type OrgTier } from '@/lib/orgs/core';
import { tierForMembers } from '@/lib/orgs/request-core';
import { rememberReturn } from '@/lib/orgs/pending-invite';
import { formatPrice, planById, pricingPlanFromParam, teamMonthly } from '@/lib/pricing';

interface RequestView { status: 'pending' | 'approved' | 'rejected'; name: string; planTier: OrgTier; members: number; decisionNote: string | null; orgId: string | null }

const INPUT = 'w-full h-control-md px-3 border border-border-strong rounded-md bg-surface text-text text-body-sm';
const LABEL = 'block text-small font-medium text-text-muted mb-1.5';
const TIER_FROM_PARAM: Record<string, OrgTier> = { 'empresa-inicial': 'EmpresaInicial', 'empresa-negocio': 'EmpresaNegocio', 'empresa-medida': 'EmpresaMedida' };

function NewOrgContent() {
  const params = useSearchParams();
  const fromParam = TIER_FROM_PARAM[pricingPlanFromParam(params?.get('plan') ?? null) ?? ''];
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [current, setCurrent] = useState<RequestView | null | undefined>(undefined);
  const [personalSub, setPersonalSub] = useState(false);
  const [form, setForm] = useState({ name: '', legalName: '', taxId: '', members: fromParam === 'EmpresaNegocio' ? 10 : 3, planTier: fromParam ?? 'EmpresaInicial' as OrgTier, note: '' });
  const [tierTouched, setTierTouched] = useState(!!fromParam);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!auth) { setUser(null); return; }
    return onAuthStateChanged(auth, u => setUser(u));
  }, []);
  useEffect(() => {
    if (user === null) rememberReturn(`/empresa/nueva${params?.get('plan') ? `?plan=${params.get('plan')}` : ''}`);
    if (!user) return;
    (async () => {
      const res = await fetch('/api/orgs/requests', { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const d = res.ok ? await res.json() : { request: null };
      setCurrent(d.request);
      setPersonalSub(!!d.personalSubscription);
    })().catch(() => setCurrent(null));
  }, [user, params]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const v = k === 'members' ? Math.max(1, Math.min(500, Number(e.target.value) || 1)) : e.target.value;
    setForm(f => ({ ...f, [k]: v, ...(k === 'members' && !tierTouched ? { planTier: tierForMembers(Number(v)) } : {}) }));
    if (k === 'planTier') setTierTouched(true);
  };
  const price = useMemo(() => (form.planTier === 'EmpresaMedida' ? null : teamMonthly(TIER_PLAN[form.planTier], form.members)), [form.planTier, form.members]);
  const domain = user?.email ? domainOf(user.email) : '';
  const usableDomain = !!user?.emailVerified && !!domain && !isPublicDomain(domain);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/orgs/requests', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken(true)}` },
        body: JSON.stringify(form),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo enviar la solicitud.');
      setCurrent(d.request);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <main className="min-h-[70vh] flex items-start justify-center px-4 py-12 bg-bg">
      <div className="w-full max-w-lg bg-surface border border-border rounded-xl p-6 md:p-8 space-y-5">
        <Building2 size={28} aria-hidden className="text-accent-text" />
        <h1 className="text-h3 text-text-heading">Pasar a Empresa</h1>

        {user === null && (
          <>
            <p className="text-body-sm text-text-muted">
              Empresa es un espacio compartido para tu equipo: créditos comunes, usuarios con roles y acceso por casos. Lo solicitas desde tu cuenta y lo activamos nosotros.
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <Button href="/login" block>Entrar</Button>
              <Button href={`/signup?plan=${params?.get('plan') ?? 'empresa-inicial'}`} variant="secondary" block>Crear cuenta</Button>
            </div>
          </>
        )}
        {user && current === undefined && <p className="text-body-sm text-text-muted">Cargando…</p>}

        {user && current?.status === 'pending' && (
          <p className="text-body-sm text-text">
            Hemos recibido tu solicitud para <strong>{current.name}</strong> ({planById(TIER_PLAN[current.planTier]).name}, {current.members} personas). La revisamos y te escribimos a {user.email} en cuanto esté activa.
          </p>
        )}
        {user && current?.status === 'approved' && (
          <>
            <p className="text-body-sm text-text"><strong>{current.name}</strong> ya está activa. Cambia al espacio de la empresa desde tu perfil e invita a tu equipo desde Usuarios y accesos.</p>
            <Button href="/empresa/usuarios">Usuarios y accesos</Button>
          </>
        )}

        {user && current !== undefined && (current === null || current.status === 'rejected') && (
          <form onSubmit={submit} className="space-y-4">
            {current?.status === 'rejected' && (
              <p className="text-body-sm text-warning-text">No pudimos activar tu solicitud anterior.{current.decisionNote ? ` ${current.decisionNote}` : ''} Puedes enviar otra.</p>
            )}
            <p className="text-body-sm text-text-muted">
              Crearemos un espacio de empresa del que serás propietario. Tu espacio personal, tus documentos y tu plan no cambian.
            </p>
            <div><label htmlFor="o-name" className={LABEL}>Nombre de la empresa *</label><input id="o-name" required value={form.name} onChange={set('name')} className={INPUT} /></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label htmlFor="o-legal" className={LABEL}>Razón social *</label><input id="o-legal" required value={form.legalName} onChange={set('legalName')} className={INPUT} /></div>
              <div><label htmlFor="o-nif" className={LABEL}>NIF *</label><input id="o-nif" required value={form.taxId} onChange={set('taxId')} className={INPUT} /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label htmlFor="o-members" className={LABEL}>Personas que usarán Avocat *</label><input id="o-members" type="number" min={1} max={500} value={form.members} onChange={set('members')} className={INPUT} /></div>
              <div>
                <label htmlFor="o-tier" className={LABEL}>Plan *</label>
                <select id="o-tier" value={form.planTier} onChange={set('planTier')} className={INPUT}>
                  {(['EmpresaInicial', 'EmpresaNegocio', 'EmpresaMedida'] as OrgTier[]).map(t => <option key={t} value={t}>{planById(TIER_PLAN[t]).name}</option>)}
                </select>
              </div>
            </div>
            <p className="text-caption text-text-muted">
              {form.planTier === 'EmpresaMedida' ? 'Empresa a Medida: condiciones y créditos por contrato; te contactamos.'
                : price === null ? `Este plan admite hasta ${form.planTier === 'EmpresaInicial' ? 6 : 20} personas. Elige un plan mayor.`
                : `${formatPrice('ES', price)}/mes con ${form.members} ${form.members === 1 ? 'persona' : 'personas'} · IVA no incluido.`}
            </p>
            <p className="text-caption text-text-muted">
              {usableDomain
                ? <>Quien entre con un email <strong>@{domain}</strong> podrá pedir unirse; tú lo apruebas. También podrás invitar por email.</>
                : domain && !isPublicDomain(domain)
                  ? <>Comprobaremos que <strong>@{domain}</strong> es de tu empresa al activarla; así tu equipo podrá pedir unirse. También podrás invitar por email.</>
                  : 'Tu email es de un proveedor público: invitarás a tu equipo por email.'}
            </p>
            <div><label htmlFor="o-note" className={LABEL}>Algo que debamos saber</label><textarea id="o-note" rows={3} value={form.note} onChange={set('note')} className={`${INPUT} h-auto py-2`} /></div>
            {personalSub && (
              <p className="text-caption text-text-muted">Tu plan personal sigue activo. Cuando la empresa esté lista, decide si lo mantienes; puedes cancelarlo desde tu perfil.</p>
            )}
            {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
            <Button type="submit" block loading={busy} disabled={price === null && form.planTier !== 'EmpresaMedida'}>Solicitar Empresa</Button>
          </form>
        )}
        <p className="text-caption text-text-muted text-center"><Link href="/precios#empresa" className="underline">Ver precios de Empresa</Link></p>
      </div>
    </main>
  );
}

export default function NewOrgPage() {
  return <Suspense fallback={null}><NewOrgContent /></Suspense>;
}
