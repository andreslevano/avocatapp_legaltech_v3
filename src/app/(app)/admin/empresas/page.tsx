'use client';

// /admin/empresas — Avocat admins: "Pasar a Empresa" requests (approve → org provisioned with the requester as
// owner, manual billing) and the organisations that exist. Checked server-side (users.isAdmin).

import { useCallback, useEffect, useState } from 'react';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { TIER_PLAN, tierDefaults, type OrgTier } from '@/lib/orgs/core';
import { planById } from '@/lib/pricing';

interface Req { id: string; name: string; legalName: string; taxId: string; planTier: OrgTier; members: number; note: string; domain: string | null; email: string; requesterName: string | null; createdAt: number | null }
interface OrgRow { id: string; name: string; planTier: OrgTier; seatsIncluded: number; extraSeats: number; domains: string[]; billingStatus: string | null; billingSource: string | null }

const INPUT = 'bg-bg border border-border-strong rounded-md px-2.5 py-1.5 text-body-sm text-text';
const TIERS: OrgTier[] = ['EmpresaInicial', 'EmpresaNegocio', 'EmpresaMedida'];

export default function AdminOrgsPage() {
  const { user, userDoc } = useAppAuth();
  const isAdmin = (userDoc as unknown as { isAdmin?: boolean }).isAdmin === true;
  const [reqs, setReqs] = useState<Req[] | null>(null);
  const [orgs, setOrgs] = useState<OrgRow[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  const headers = useCallback(async () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }), [user]);
  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([
        fetch('/api/admin/org-requests', { headers: await headers() }).then(r => r.json()),
        fetch('/api/admin/orgs', { headers: await headers() }).then(r => r.json()),
      ]);
      setReqs(a.pending ?? []); setOrgs(b.orgs ?? []);
    } catch { setError('No se pudo cargar.'); }
  }, [headers]);
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  const decide = async (r: Req, approve: boolean, opts: Record<string, unknown>) => {
    setBusy(r.id + approve); setError(''); setNotice('');
    try {
      const res = await fetch('/api/admin/org-requests', { method: 'POST', headers: await headers(), body: JSON.stringify({ id: r.id, approve, ...opts }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo guardar.');
      setNotice(approve ? `${r.name} creada. Hemos avisado a ${r.email}.` : 'Solicitud rechazada.');
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };

  if (!isAdmin) return <div className="flex flex-col h-full"><AppHeader title="Empresas" /><p className="p-6 text-body-sm text-text-muted">Solo los administradores de Avocat.</p></div>;
  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Empresas" subtitle={reqs ? `${reqs.length} solicitudes pendientes` : undefined} />
      <div className="p-4 md:p-6 max-w-4xl space-y-6 overflow-auto">
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
        {notice && <p role="status" className="text-body-sm text-success-text">{notice}</p>}
        <section aria-labelledby="req-h" className="space-y-3">
          <h2 id="req-h" className="text-h4 text-text-heading">Solicitudes «Pasar a Empresa»</h2>
          {reqs?.length === 0 && <p className="text-body-sm text-text-muted">No hay solicitudes pendientes.</p>}
          {reqs?.map(r => <RequestCard key={r.id} r={r} busy={busy} onDecide={decide} />)}
        </section>
        <section aria-labelledby="orgs-h" className="space-y-2">
          <h2 id="orgs-h" className="text-h4 text-text-heading">Empresas</h2>
          {orgs?.length === 0 && <p className="text-body-sm text-text-muted">Aún no hay empresas.</p>}
          <ul className="divide-y divide-border bg-surface border border-border rounded-lg">
            {orgs?.map(o => (
              <li key={o.id} className="px-4 py-2 flex flex-wrap gap-x-3 text-body-sm">
                <span className="text-text font-medium">{o.name}</span>
                <span className="text-text-muted">{planById(TIER_PLAN[o.planTier]).name} · {o.seatsIncluded + (o.extraSeats ?? 0)} usuarios · {o.domains.join(', ') || 'sin dominio'} · {o.billingStatus ?? '—'}{o.billingSource === 'manual' ? ' (manual)' : ''}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function RequestCard({ r, busy, onDecide }: { r: Req; busy: string; onDecide: (r: Req, approve: boolean, opts: Record<string, unknown>) => void }) {
  const [tier, setTier] = useState<OrgTier>(r.planTier);
  const d = tierDefaults(tier);
  const [extra, setExtra] = useState(String(Math.max(0, Math.min(r.members, d.seatsMax ?? r.members) - d.seatsIncluded)));
  const [mfw, setMfw] = useState(r.domain === 'mobilityforwork.es');
  const [credits, setCredits] = useState('');
  const [note, setNote] = useState('');
  return (
    <div className="bg-surface border border-border rounded-lg p-4 space-y-3">
      <div>
        <p className="text-body-sm font-medium text-text-heading">{r.name} <span className="text-text-muted font-normal">· {r.legalName} · {r.taxId}</span></p>
        <p className="text-caption text-text-muted">{r.requesterName ? `${r.requesterName} · ` : ''}{r.email} · {r.members} personas · dominio {r.domain ?? '—'}</p>
        {r.note && <p className="text-caption text-text mt-1">{r.note}</p>}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-caption text-text-muted">Plan
          <select value={tier} onChange={e => setTier(e.target.value as OrgTier)} className={`${INPUT} block mt-1`}>
            {TIERS.map(t => <option key={t} value={t}>{planById(TIER_PLAN[t]).name}</option>)}
          </select>
        </label>
        {tier !== 'EmpresaMedida' && (
          <label className="text-caption text-text-muted">Usuarios extra (incluidos {d.seatsIncluded}, máx. {d.seatsMax})
            <input type="number" min={0} value={extra} onChange={e => setExtra(e.target.value)} className={`${INPUT} block mt-1 w-28`} />
          </label>
        )}
        {tier === 'EmpresaMedida' && (
          <label className="text-caption text-text-muted">Créditos al mes (contrato)
            <input type="number" min={0} value={credits} onChange={e => setCredits(e.target.value)} className={`${INPUT} block mt-1 w-32`} />
          </label>
        )}
        <label className="flex items-center gap-2 text-caption text-text">
          <input type="checkbox" checked={mfw} onChange={e => setMfw(e.target.checked)} /> Plantillas MOBIFORWORK (NDA y contrato de servicios)
        </label>
      </div>
      <input value={note} onChange={e => setNote(e.target.value)} placeholder="Nota para la persona (opcional)" className={`${INPUT} w-full`} />
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" loading={busy === r.id + 'false'} onClick={() => onDecide(r, false, { note })}>Rechazar</Button>
        <Button size="sm" loading={busy === r.id + 'true'} onClick={() => onDecide(r, true, {
          planTier: tier, extraSeats: tier === 'EmpresaMedida' ? 0 : Number(extra) || 0, templates: mfw ? 'mobilityforwork' : undefined,
          monthlyCredits: tier === 'EmpresaMedida' ? Number(credits) || null : undefined, note,
        })}>Crear empresa</Button>
      </div>
    </div>
  );
}
