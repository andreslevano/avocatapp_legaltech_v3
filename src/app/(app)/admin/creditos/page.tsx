'use client';

// /admin/creditos — credit usage by action and plan over a period (phase 1, shadow mode): what the
// engine charged (or would have charged), refunds and how often enforce would have blocked. Used to
// size real AI costs before CREDITS_MODE=enforce. Admins only (users.isAdmin, checked server-side too).

import { useCallback, useEffect, useState } from 'react';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { useAppAuth } from '@/contexts/AppAuthContext';
import type { Report } from '@/lib/credits/report';

const FIELD = 'bg-bg border border-border-strong rounded-lg px-3 py-2 text-caption font-sans text-text focus:border-accent-border';
const LABEL = 'block text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-1';
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const n = (v: number) => v.toLocaleString('es-ES');

const MODE_LABEL = { off: 'Desactivado', shadow: 'En sombra (no cobra)', enforce: 'Cobrando' } as const;

export default function CreditsAdminPage() {
  const { user, userDoc } = useAppAuth();
  const isAdmin = (userDoc as unknown as { isAdmin?: boolean }).isAdmin === true;
  const [from, setFrom] = useState(iso(Date.now() - 30 * 86_400_000));
  const [to, setTo] = useState(iso(Date.now()));
  const [data, setData] = useState<(Report & { mode: keyof typeof MODE_LABEL; truncated: boolean }) | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try {
      const res = await fetch(`/api/admin/credits/report?from=${from}&to=${to}`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'No se pudo cargar el informe.');
      setData(body);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }, [from, to, user]);

  useEffect(() => { if (isAdmin) load(); }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isAdmin) {
    return (
      <div className="flex flex-col h-full">
        <AppHeader title="Consumo de créditos" />
        <p className="p-6 text-body-sm text-text-muted">Solo los administradores pueden ver el consumo de créditos.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Consumo de créditos" subtitle={data ? `Modo: ${MODE_LABEL[data.mode]}` : undefined} />
      <div className="p-4 md:p-6 space-y-4 max-w-5xl">
        <div className="flex flex-wrap items-end gap-3">
          <div><label htmlFor="cr-from" className={LABEL}>Desde</label><input id="cr-from" type="date" className={FIELD} value={from} onChange={e => setFrom(e.target.value)} /></div>
          <div><label htmlFor="cr-to" className={LABEL}>Hasta</label><input id="cr-to" type="date" className={FIELD} value={to} onChange={e => setTo(e.target.value)} /></div>
          <Button variant="primary" size="md" loading={busy} onClick={load}>Actualizar</Button>
        </div>
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
        {data && (
          <>
            <dl className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                ['Acciones', n(data.totals.count)], ['Créditos', n(data.totals.credits)], ['Usuarios', n(data.totals.users)],
                ['Devueltos', n(data.totals.refunded)], ['Bloquearía', n(data.totals.wouldBlock)],
              ].map(([k, v]) => (
                <div key={k} className="bg-surface border border-border rounded-lg p-3">
                  <dt className="text-caption text-text-muted">{k}</dt>
                  <dd className="text-h4 font-semibold text-text-heading">{v}</dd>
                </div>
              ))}
            </dl>
            {data.truncated && <p className="text-caption text-warning-text">Hay más de 20.000 movimientos: acorta el periodo para ver el total.</p>}
            <div className="overflow-x-auto bg-surface border border-border rounded-lg">
              <table className="w-full text-body-sm">
                <caption className="sr-only">Consumo de créditos por acción y plan</caption>
                <thead className="text-caption text-text-muted text-left">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">Acción</th>
                    <th scope="col" className="px-3 py-2 font-medium">Plan</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">Veces</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">Créditos</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">Usuarios</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">Devueltos</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">Bloquearía</th>
                  </tr>
                </thead>
                <tbody>
                  {data.lines.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-text-muted">Sin movimientos en este periodo.</td></tr>}
                  {data.lines.map(l => (
                    <tr key={`${l.action}|${l.plan}`} className="border-t border-border">
                      <td className="px-3 py-2 text-text">{l.action}</td>
                      <td className="px-3 py-2 text-text-muted">{l.plan}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(l.count)}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-medium text-text-heading">{n(l.credits)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(l.users)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(l.refunded)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(l.wouldBlock)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
