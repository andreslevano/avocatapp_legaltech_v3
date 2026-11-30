'use client';

// Space switcher (profile panel): "Personal" + each Empresa the person belongs to, plus domain proposals
// ("Únete a {Empresa}", admin approves — D10). Renders nothing for people with no organisation and no
// proposal, so the panel looks exactly as before for them.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Building2, Check, Inbox, User as UserIcon } from 'lucide-react';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import { PERSONAL, ROLE_LABEL, type OrgRole, type Space } from '@/lib/orgs/core';

interface MyOrg { id: string; name: string; role: OrgRole }
interface Proposal { orgId: string; orgName: string; requested: boolean }

export default function SpaceSwitcher({ onSwitched }: { onSwitched?: () => void }) {
  const { user } = useAppAuth();
  const { space, switchTo, switching } = useSpace();
  const [orgs, setOrgs] = useState<MyOrg[] | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/orgs/me', { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
        if (!res.ok) return;
        const d = await res.json() as { orgs: MyOrg[]; proposals: Proposal[]; sharedWithMe?: number };
        if (alive) { setOrgs(d.orgs); setProposals(d.proposals ?? []); setSharedWithMe(d.sharedWithMe ?? 0); }
      } catch { /* the switcher just doesn't show */ }
    })();
    return () => { alive = false; };
  }, [user]);

  if (!orgs || (orgs.length === 0 && proposals.length === 0 && sharedWithMe === 0)) return null;

  const go = async (s: Space) => {
    setError(null);
    try { await switchTo(s); onSwitched?.(); } catch (e) { setError((e as Error).message); }
  };
  const answer = async (orgId: string, action: 'request' | 'dismiss') => {
    setBusy(orgId); setError(null);
    try {
      const res = await fetch('/api/orgs/proposals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ orgId, action }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'No se pudo enviar.');
      setProposals(p => action === 'dismiss' ? p.filter(x => x.orgId !== orgId) : p.map(x => x.orgId === orgId ? { ...x, requested: true } : x));
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };

  const row = 'w-full flex items-center gap-3 px-3 py-2 rounded-lg text-caption font-sans text-left transition-colors disabled:opacity-60';
  const activeOrgId = space.kind === 'org' ? space.orgId : null;

  return (
    <div className="px-2 py-2 border-b border-border">
      {orgs.length > 0 && (
        <>
          <p className="px-3 pb-1 text-label font-sans font-semibold uppercase tracking-widest text-text-muted">Espacio</p>
          <div role="radiogroup" aria-label="Espacio de trabajo" className="space-y-0.5">
            <button type="button" role="radio" aria-checked={!activeOrgId} disabled={switching} onClick={() => !activeOrgId || go(PERSONAL)}
              className={`${row} ${!activeOrgId ? 'bg-surface-muted text-text-heading' : 'text-text hover:bg-surface-muted'}`}>
              <UserIcon size={16} aria-hidden className="flex-shrink-0" />
              <span className="flex-1 min-w-0 truncate">Personal</span>
              {!activeOrgId && <Check size={14} aria-hidden className="text-accent-text" />}
            </button>
            {orgs.map(o => (
              <button key={o.id} type="button" role="radio" aria-checked={activeOrgId === o.id} disabled={switching}
                onClick={() => activeOrgId === o.id || go({ kind: 'org', orgId: o.id })}
                className={`${row} ${activeOrgId === o.id ? 'bg-surface-muted text-text-heading' : 'text-text hover:bg-surface-muted'}`}>
                <Building2 size={16} aria-hidden className="flex-shrink-0" />
                <span className="flex-1 min-w-0 truncate">{o.name}</span>
                <span className="text-caption text-text-muted">{ROLE_LABEL[o.role]}</span>
                {activeOrgId === o.id && <Check size={14} aria-hidden className="text-accent-text" />}
              </button>
            ))}
          </div>
        </>
      )}
      {sharedWithMe > 0 && (
        <Link href="/compartido" onClick={onSwitched} className={`${row} text-text hover:bg-surface-muted mt-0.5`}>
          <Inbox size={16} aria-hidden className="flex-shrink-0" />
          <span className="flex-1 min-w-0 truncate">Compartido conmigo</span>
          <span className="text-caption text-text-muted">{sharedWithMe}</span>
        </Link>
      )}
      {proposals.map(p => (
        <div key={p.orgId} className="mx-1 mt-2 px-3 py-2.5 rounded-xl border border-accent-border bg-accent-subtle">
          <p className="text-caption font-sans font-semibold text-text-heading">Únete a {p.orgName}</p>
          {p.requested ? (
            <p className="mt-1 text-caption text-text-muted">Solicitud enviada. Un administrador de {p.orgName} la revisará.</p>
          ) : (
            <>
              <p className="mt-1 text-caption text-text-muted">Tu email es de esta empresa. Si te unes, tendrás un espacio de empresa aparte; tu espacio personal no cambia.</p>
              <div className="mt-2 flex gap-2">
                <button type="button" disabled={busy === p.orgId} onClick={() => answer(p.orgId, 'request')}
                  className="px-2.5 py-1.5 rounded-lg bg-accent text-text-on-accent text-caption font-sans font-medium hover:bg-accent-hover disabled:opacity-50">
                  Solicitar unirme
                </button>
                <button type="button" disabled={busy === p.orgId} onClick={() => answer(p.orgId, 'dismiss')}
                  className="px-2.5 py-1.5 rounded-lg text-caption font-sans text-text-muted hover:text-text">
                  No, gracias
                </button>
              </div>
            </>
          )}
        </div>
      ))}
      {error && <p role="alert" className="px-3 pt-2 text-caption text-danger-text">{error}</p>}
    </div>
  );
}
