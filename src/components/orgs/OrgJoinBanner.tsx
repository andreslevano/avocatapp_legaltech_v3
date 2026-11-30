'use client';

// "Tu email es de {Empresa}" banner (personal space): people whose email domain belongs to a company in
// Avocat can ask to join it, or dismiss it for good. An admin of the company approves (D10).

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Building2, X } from 'lucide-react';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';

interface Proposal { orgId: string; orgName: string; requested: boolean; needsVerification?: boolean }

export default function OrgJoinBanner() {
  const { user } = useAppAuth();
  const { space } = useSpace();
  const [p, setP] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await fetch('/api/orgs/me', { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      if (!res.ok) return;
      const first = ((await res.json()).proposals as Proposal[] | undefined)?.find(x => !x.requested) ?? null;
      if (alive) setP(first);
    })().catch(() => undefined);
    return () => { alive = false; };
  }, [user]);

  if (!p || space.kind !== 'personal') return null;

  const answer = async (action: 'request' | 'dismiss') => {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/orgs/proposals', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken(true)}` },
        body: JSON.stringify({ orgId: p.orgId, action }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'No se pudo enviar.');
      if (action === 'dismiss') setP(null); else setSent(true);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div role="region" aria-label={`Unirte a ${p.orgName}`} className="mx-4 mt-3 md:mx-6 rounded-lg border border-accent-border bg-accent-subtle px-4 py-3 flex flex-wrap items-center gap-3">
      <Building2 size={18} aria-hidden className="text-accent-text flex-shrink-0" />
      <p className="flex-1 min-w-48 text-body-sm text-text">
        {sent
          ? <>Solicitud enviada. Un administrador de <strong>{p.orgName}</strong> la revisará.</>
          : <>Tu email es de <strong>{p.orgName}</strong>. Únete para trabajar en su espacio de empresa; tu espacio personal no cambia.</>}
      </p>
      {!sent && (p.needsVerification
        ? <Link href="/empresa/unirme" className="text-body-sm text-accent-text underline">Verificar mi email para unirme</Link>
        : <button type="button" disabled={busy} onClick={() => answer('request')} className="px-3 py-1.5 rounded-md bg-accent text-text-on-accent text-body-sm font-medium hover:bg-accent-hover disabled:opacity-50">Solicitar unirme</button>)}
      {!sent && (
        <button type="button" disabled={busy} onClick={() => answer('dismiss')} aria-label="No, gracias" className="p-1 rounded-md text-text-muted hover:text-text">
          <X size={16} aria-hidden />
        </button>
      )}
      {error && <p role="alert" className="w-full text-caption text-danger-text">{error}</p>}
    </div>
  );
}
