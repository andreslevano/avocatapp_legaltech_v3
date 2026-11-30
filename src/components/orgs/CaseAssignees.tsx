'use client';

// "Asignados" on an Empresa case (owner/admin): who works on it. Members with scope "Solo casos asignados"
// see only the cases (and their documents, contracts and signatures) they're assigned to.

import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';

interface M { uid: string; name: string | null; email: string; scope: string }

export default function CaseAssignees({ caseId, assignees }: { caseId: string; assignees: string[] }) {
  const { user } = useAppAuth();
  const { org, canManage } = useSpace();
  const [members, setMembers] = useState<M[] | null>(null);
  const [picked, setPicked] = useState<string[]>(assignees);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => { setPicked(assignees); }, [assignees]);
  useEffect(() => {
    if (!org || !canManage) return;
    (async () => {
      const res = await fetch(`/api/orgs/${org.id}/members`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      if (res.ok) setMembers(((await res.json()).members as M[]).filter(m => (m as unknown as { status: string }).status === 'active'));
    })().catch(() => undefined);
  }, [org, canManage, user]);

  if (!org) return null;
  const names = (ids: string[]) => ids.map(id => members?.find(m => m.uid === id)?.name || members?.find(m => m.uid === id)?.email || '…').join(', ');
  if (!canManage) {
    return assignees.length ? <p className="text-caption text-text-muted flex items-center gap-1.5"><Users size={14} aria-hidden /> Caso asignado</p> : null;
  }
  const dirty = [...picked].sort().join() !== [...assignees].sort().join();
  const save = async () => {
    setBusy(true); setMsg('');
    try {
      const res = await fetch(`/api/orgs/${org.id}/assignees`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ caseId, assignees: picked }),
      });
      const d = await res.json().catch(() => ({}));
      setMsg(res.ok ? 'Asignación guardada.' : d.error ?? 'No se pudo guardar.');
    } finally { setBusy(false); }
  };
  return (
    <fieldset className="bg-surface border border-border rounded-lg p-3 space-y-2">
      <legend className="px-1 text-caption font-medium text-text-muted flex items-center gap-1.5"><Users size={14} aria-hidden /> Asignados</legend>
      {!members ? <p className="text-caption text-text-muted">Cargando…</p> : (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {members.map(m => (
            <label key={m.uid} className="flex items-center gap-1.5 text-body-sm text-text">
              <input type="checkbox" checked={picked.includes(m.uid)} onChange={e => setPicked(p => e.target.checked ? [...p, m.uid] : p.filter(x => x !== m.uid))} />
              {m.name || m.email}{m.scope === 'assigned' ? <span className="text-caption text-text-muted">(solo asignados)</span> : null}
            </label>
          ))}
        </div>
      )}
      {picked.length > 0 && members && <p className="text-caption text-text-muted">Trabajan en este caso: {names(picked)}</p>}
      <div className="flex items-center gap-2">
        {dirty && <Button size="sm" variant="secondary" loading={busy} onClick={save}>Guardar asignación</Button>}
        {msg && <span role="status" className="text-caption text-text-muted">{msg}</span>}
      </div>
    </fieldset>
  );
}
