'use client';

// /empresa/invitacion/{token} — accept an Empresa invite (explicit consent). Works signed out: the token
// is remembered and the app brings the person back here after login / sign-up (AppShellClient).
// Accepting needs the invited email, verified; the personal space is never touched.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { Building2 } from 'lucide-react';
import { auth } from '@/lib/firebase';
import { Button } from '@/components/ui/Button';
import { ROLE_LABEL, type OrgRole } from '@/lib/orgs/core';
import { rememberInvite, forgetInvite } from '@/lib/orgs/pending-invite';

type Peek = { orgName: string; role: OrgRole; email: string; state: 'pending' | 'accepted' | 'revoked' | 'expired' };

const STATE_TEXT: Record<Exclude<Peek['state'], 'pending'>, string> = {
  accepted: 'Esta invitación ya se ha usado.',
  revoked: 'La empresa ha retirado esta invitación.',
  expired: 'Esta invitación ha caducado. Pide una nueva al administrador de la empresa.',
};

export default function InvitePage({ params }: { params: { token: string } }) {
  const router = useRouter();
  const [peek, setPeek] = useState<Peek | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch(`/api/orgs/invite/${encodeURIComponent(params.token)}`)
      .then(async r => (r.ok ? setPeek(await r.json()) : setNotFound(true)))
      .catch(() => setNotFound(true));
  }, [params.token]);

  useEffect(() => {
    if (!auth) { setUser(null); return; }
    return onAuthStateChanged(auth, u => setUser(u));
  }, []);

  useEffect(() => { if (peek?.state === 'pending' && user === null) rememberInvite(params.token); }, [peek, user, params.token]);

  const accept = async () => {
    if (!user) return;
    setBusy(true); setError('');
    try {
      const token = await user.getIdToken(true);   // fresh: email_verified must be current
      const res = await fetch(`/api/orgs/invite/${encodeURIComponent(params.token)}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo aceptar la invitación.');
      forgetInvite();
      await fetch('/api/orgs/space', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ space: { kind: 'org', orgId: d.orgId } }),
      }).catch(() => undefined);
      router.push('/panel');
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  return (
    <main className="min-h-[70vh] flex items-center justify-center px-4 py-16 bg-bg">
      <div className="w-full max-w-md bg-surface border border-border rounded-xl p-6 md:p-8 space-y-5">
        <Building2 size={28} aria-hidden className="text-accent-text" />
        {notFound && (
          <>
            <h1 className="text-h3 text-text-heading">Invitación no encontrada</h1>
            <p className="text-body-sm text-text-muted">Revisa el enlace o pide una nueva invitación al administrador de la empresa.</p>
          </>
        )}
        {!notFound && !peek && <p className="text-body-sm text-text-muted">Cargando invitación…</p>}
        {peek && (
          <>
            <h1 className="text-h3 text-text-heading">Únete a {peek.orgName}</h1>
            {peek.state !== 'pending' ? (
              <p className="text-body-sm text-text-muted">{STATE_TEXT[peek.state]}</p>
            ) : (
              <>
                <p className="text-body-sm text-text">
                  Te invitan como <strong>{ROLE_LABEL[peek.role].toLowerCase()}</strong>. La invitación es para <strong>{peek.email}</strong>.
                </p>
                <p className="text-body-sm text-text-muted">
                  Tendrás un espacio de empresa aparte. Tu espacio personal, tus documentos y tu plan no cambian, y cambias de espacio con un clic.
                  El uso en el espacio de la empresa lo paga la empresa.
                </p>
                {user === undefined && <p className="text-body-sm text-text-muted">Comprobando tu sesión…</p>}
                {user && (
                  <>
                    <p className="text-caption text-text-muted">Has entrado como {user.email}.</p>
                    <Button block loading={busy} onClick={accept}>Unirme a {peek.orgName}</Button>
                  </>
                )}
                {user === null && (
                  <div className="space-y-2">
                    <Button block href="/login">Entrar para aceptar</Button>
                    <p className="text-caption text-text-muted text-center">
                      ¿No tienes cuenta? <Link href="/signup?plan=particular" className="text-accent-text underline">Créala con ese email</Link>. No necesitas un plan de pago para trabajar en la empresa.
                    </p>
                  </div>
                )}
                {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
