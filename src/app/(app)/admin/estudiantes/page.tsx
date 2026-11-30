'use client';

// /admin/estudiantes — manual verification of Estudiante requests (D4). Admins only (checked server-side too).
import { useCallback, useEffect, useState } from 'react';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { useAppAuth } from '@/contexts/AppAuthContext';

type Pending = { uid: string; name: string; loginEmail: string; email: string; note: string };

export default function StudentsAdminPage() {
  const { user, userDoc } = useAppAuth();
  const isAdmin = (userDoc as unknown as { isAdmin?: boolean }).isAdmin === true;
  const [items, setItems] = useState<Pending[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const auth = useCallback(async () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }), [user]);
  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch('/api/admin/students', { headers: await auth() });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? 'No se pudo cargar.');
      setItems(d.pending);
    } catch (e) { setError((e as Error).message); }
  }, [auth]);
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  const decide = async (uid: string, decision: 'verified' | 'rejected') => {
    setBusy(uid + decision);
    try {
      const res = await fetch('/api/admin/students', { method: 'POST', headers: await auth(), body: JSON.stringify({ uid, decision }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'No se pudo guardar.');
      setItems(prev => (prev ?? []).filter(p => p.uid !== uid));
    } catch (e) { setError((e as Error).message); }
    setBusy('');
  };

  if (!isAdmin) {
    return <div className="flex flex-col h-full"><AppHeader title="Verificación de estudiantes" /><p className="p-6 text-body-sm text-text-muted">Solo los administradores pueden verificar estudiantes.</p></div>;
  }
  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Verificación de estudiantes" subtitle={items ? `${items.length} pendientes` : undefined} />
      <div className="p-4 md:p-6 max-w-3xl space-y-3">
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
        {items?.length === 0 && <p className="text-body-sm text-text-muted">No hay solicitudes pendientes.</p>}
        {items?.map(p => (
          <div key={p.uid} className="bg-surface border border-border rounded-lg p-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-body-sm font-medium text-text-heading">{p.name || '—'}</p>
              <p className="text-caption text-text-muted">Email universitario: <span className="text-text">{p.email}</span> · Acceso: {p.loginEmail}</p>
              {p.note && <p className="text-caption text-text mt-1">{p.note}</p>}
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" loading={busy === p.uid + 'rejected'} onClick={() => decide(p.uid, 'rejected')}>Rechazar</Button>
              <Button variant="primary" size="sm" loading={busy === p.uid + 'verified'} onClick={() => decide(p.uid, 'verified')}>Verificar</Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
