'use client';

// /empresa/consumo — Consumo de créditos (owner/admin of the active Empresa): the shared pool this period,
// usage by member and by action, and each member's monthly limit (set in Usuarios y accesos).

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import AppHeader from '@/components/layout/AppHeader';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import { creditsLabel } from '@/lib/credits/client';
import { ROLE_LABEL, type OrgRole } from '@/lib/orgs/core';

const ACTION_LABEL: Record<string, string> = {
  consulta: 'Consultas', 'consulta-documento': 'Documentos desde el agente', documento: 'Documentos', analisis: 'Análisis',
  extraccion: 'Extracción de datos', investigacion: 'Investigación', 'caso-desde-documentos': 'Casos desde documentos',
  'contrato-analisis': 'Análisis de contratos', 'revision-legal': 'Revisión legal', 'email-analisis': 'Análisis de emails',
  'email-busqueda': 'Búsqueda de emails', 'email-resumen': 'Resúmenes de emails', 'email-respuesta': 'Respuestas de email',
};

interface Usage {
  org: { name: string };
  pool: { balance: number; monthly: number | null; used: number; periodStart: number | null; periodEnd: number | null; signatures: { allowance: number | null; used: number; packs: number } };
  total: number;
  byAction: Record<string, number>;
  members: { uid: string; name: string | null; email: string; role: OrgRole; limit: number | null; used: number }[];
}

const date = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) : '—');

export default function OrgUsagePage() {
  const { user } = useAppAuth();
  const { org, canManage } = useSpace();
  const [data, setData] = useState<Usage | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!org) return;
    try {
      const res = await fetch(`/api/orgs/${org.id}/usage`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? 'No se pudo cargar.');
      setData(d);
    } catch (e) { setError((e as Error).message); }
  }, [org, user]);
  useEffect(() => { if (canManage) load(); }, [canManage, load]);

  if (!org || !canManage) {
    return (
      <div className="flex flex-col h-full">
        <AppHeader title="Consumo de créditos" />
        <p className="p-6 text-body-sm text-text-muted">{org ? 'Solo los administradores de la empresa ven el consumo.' : 'Cambia al espacio de tu empresa para ver su consumo.'}</p>
      </div>
    );
  }

  const actions = data ? Object.entries(data.byAction).sort((a, b) => b[1] - a[1]) : [];
  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Consumo de créditos" subtitle={data ? `${data.org.name} · del ${date(data.pool.periodStart)} al ${date(data.pool.periodEnd)}` : undefined} />
      <div className="p-4 md:p-6 max-w-4xl space-y-6 overflow-auto">
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
        {!data && !error && <p className="text-body-sm text-text-muted">Cargando…</p>}
        {data && (
          <>
            <section aria-label="Bolsa compartida" className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {[
                ['Disponibles', creditsLabel(data.pool.balance)],
                ['Usados este periodo', creditsLabel(data.total)],
                ['Créditos al mes', data.pool.monthly === null ? 'Por contrato' : creditsLabel(data.pool.monthly)],
                ['Envíos a firma', data.pool.signatures.allowance === null ? '—' : `${data.pool.signatures.used} de ${data.pool.signatures.allowance}${data.pool.signatures.packs ? ` + ${data.pool.signatures.packs}` : ''}`],
              ].map(([k, v]) => (
                <div key={k} className="bg-surface border border-border rounded-lg p-4">
                  <p className="text-caption text-text-muted">{k}</p>
                  <p className="text-h4 text-text-heading mt-1">{v}</p>
                </div>
              ))}
            </section>

            <section aria-labelledby="by-member" className="bg-surface border border-border rounded-lg p-4 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="by-member" className="text-h4 text-text-heading">Por persona</h2>
                <Link href="/empresa/usuarios" className="text-caption text-accent-text underline">Cambiar límites</Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-body-sm">
                  <thead>
                    <tr className="text-left text-caption text-text-muted">
                      <th scope="col" className="py-2 pr-3 font-medium">Persona</th>
                      <th scope="col" className="py-2 pr-3 font-medium">Rol</th>
                      <th scope="col" className="py-2 pr-3 font-medium text-right">Usados</th>
                      <th scope="col" className="py-2 font-medium text-right">Límite mensual</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.members.map(m => {
                      const near = m.limit !== null && m.used >= m.limit * 0.8;
                      return (
                        <tr key={m.uid}>
                          <td className="py-2 pr-3 text-text truncate">{m.name || m.email}</td>
                          <td className="py-2 pr-3 text-text-muted">{ROLE_LABEL[m.role]}</td>
                          <td className={`py-2 pr-3 text-right tabular-nums ${near ? 'text-warning-text' : 'text-text'}`}>{m.used.toLocaleString('es-ES')}</td>
                          <td className="py-2 text-right tabular-nums text-text-muted">{m.limit === null ? 'Sin límite' : m.limit.toLocaleString('es-ES')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <section aria-labelledby="by-action" className="bg-surface border border-border rounded-lg p-4 space-y-2">
              <h2 id="by-action" className="text-h4 text-text-heading">Por tipo de acción</h2>
              {actions.length === 0 ? <p className="text-body-sm text-text-muted">Aún no hay consumo en este periodo.</p> : (
                <ul className="divide-y divide-border">
                  {actions.map(([a, n]) => (
                    <li key={a} className="py-2 flex justify-between text-body-sm">
                      <span className="text-text">{ACTION_LABEL[a] ?? a}</span>
                      <span className="tabular-nums text-text">{creditsLabel(n)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
