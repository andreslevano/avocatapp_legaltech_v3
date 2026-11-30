'use client';

// /empresa/externos — Clientes, partners y proveedores con acceso al portal (phase 4). Owner/admin give and
// remove access; editors see the list (they share documents with them). Externals don't take seats, don't
// spend credits and never generate: they review, comment and sign what you share.

import { useCallback, useEffect, useState } from 'react';
import { Trash2, UserPlus } from 'lucide-react';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import { getClients, type ClientDoc } from '@/lib/firestore';
import { EXTERNAL_ROLE_LABEL, RELATIONSHIPS, relationshipLabel, type External, type ExternalRole, type Relationship } from '@/lib/orgs/externals-core';

const INPUT = 'bg-bg border border-border-strong rounded-md px-2.5 py-1.5 text-body-sm text-text focus:border-accent-border';

export default function ExternalsPage() {
  const { user } = useAppAuth();
  const { org, ownerKey, canWrite, canManage } = useSpace();
  const [rows, setRows] = useState<External[] | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const [clients, setClients] = useState<ClientDoc[]>([]);
  const [form, setForm] = useState({ email: '', name: '', relationship: 'client' as Relationship, role: 'viewer' as ExternalRole, clientId: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const headers = useCallback(async () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }), [user]);
  const base = org ? `/api/orgs/${org.id}/externals` : '';
  const load = useCallback(async () => {
    if (!base) return;
    const res = await fetch(base, { headers: await headers() });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setError(d.error ?? 'No se pudo cargar.'); return; }
    setRows(d.externals); setLimit(d.limit ?? null);
  }, [base, headers]);
  useEffect(() => { if (canWrite) load(); }, [canWrite, load]);
  useEffect(() => { if (org && canManage) getClients(ownerKey).then(setClients).catch(() => undefined); }, [org, canManage, ownerKey]);

  const call = async (key: string, url: string, method: string, body?: unknown, ok?: string) => {
    setBusy(key); setError(''); setNotice('');
    try {
      const res = await fetch(url, { method, headers: await headers(), ...(body ? { body: JSON.stringify(body) } : {}) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo guardar.');
      if (ok) setNotice(ok);
      await load();
      return true;
    } catch (e) { setError((e as Error).message); return false; } finally { setBusy(''); }
  };

  if (!org || !canWrite) {
    return <div className="flex flex-col h-full"><AppHeader title="Externos" /><p className="p-6 text-body-sm text-text-muted">{org ? 'Tu rol en la empresa es de solo lectura.' : 'Cambia al espacio de tu empresa para gestionar sus externos.'}</p></div>;
  }

  const full = limit !== null && (rows?.length ?? 0) >= limit;
  const pickClient = (id: string) => {
    const c = clients.find(x => x.id === id);
    setForm(f => ({ ...f, clientId: id, ...(c ? { email: c.email || f.email, name: c.company || c.name, relationship: 'client' } : {}) }));
  };
  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Externos" subtitle={rows ? `${rows.length}${limit !== null ? ` de ${limit}` : ''} con acceso al portal` : undefined} />
      <div className="p-4 md:p-6 max-w-4xl space-y-6 overflow-auto">
        <p className="text-body-sm text-text-muted">
          {relationshipLabel(org, 'client', true)}, {relationshipLabel(org, 'partner', true).toLowerCase()} y {relationshipLabel(org, 'provider', true).toLowerCase()} ven en su portal solo lo que compartas con ellos, comentan y firman. No ocupan plaza, no gastan créditos y no generan documentos.
          Para compartir, abre un documento o una negociación y pulsa «Compartir».
        </p>
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
        {notice && <p role="status" className="text-body-sm text-success-text">{notice}</p>}

        {canManage && (
          <section aria-labelledby="add-h" className="bg-surface border border-border rounded-lg p-4 space-y-3">
            <h2 id="add-h" className="text-h4 text-text-heading">Dar acceso al portal</h2>
            {clients.length > 0 && (
              <label className="block text-caption text-text-muted">Desde un cliente (opcional)
                <select value={form.clientId} onChange={e => pickClient(e.target.value)} className={`${INPUT} w-full mt-1`}>
                  <option value="">—</option>
                  {clients.map(c => <option key={c.id} value={c.id}>{c.company || c.name}{c.email ? ` · ${c.email}` : ''}</option>)}
                </select>
              </label>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="text-caption text-text-muted">Email
                <input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} placeholder="persona@cliente.es" className={`${INPUT} w-full mt-1`} />
              </label>
              <label className="text-caption text-text-muted">Nombre
                <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className={`${INPUT} w-full mt-1`} />
              </label>
              <label className="text-caption text-text-muted">Relación
                <select value={form.relationship} onChange={e => setForm(f => ({ ...f, relationship: e.target.value as Relationship }))} className={`${INPUT} w-full mt-1`}>
                  {RELATIONSHIPS.map(r => <option key={r} value={r}>{relationshipLabel(org, r)}</option>)}
                </select>
              </label>
              <label className="text-caption text-text-muted">Puede
                <select value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value as ExternalRole }))} className={`${INPUT} w-full mt-1`}>
                  {(['viewer', 'signer'] as ExternalRole[]).map(r => <option key={r} value={r}>{EXTERNAL_ROLE_LABEL[r]}</option>)}
                </select>
              </label>
            </div>
            <Button icon={UserPlus} loading={busy === 'add'} disabled={!form.email.trim() || full}
              onClick={async () => { if (await call('add', base, 'POST', form, `Acceso dado a ${form.email}. Le hemos enviado un email.`)) setForm({ email: '', name: '', relationship: 'client', role: 'viewer', clientId: '' }); }}>
              Dar acceso
            </Button>
            {full && <p className="text-caption text-warning-text">Has llegado a los {limit} externos de tu plan. Quita alguno o <a href="/contacto?motivo=empresa" className="underline">habla con ventas</a>.</p>}
          </section>
        )}

        <section aria-labelledby="list-h" className="bg-surface border border-border rounded-lg p-4 space-y-2">
          <h2 id="list-h" className="text-h4 text-text-heading">Con acceso</h2>
          {rows?.length === 0 && <p className="text-body-sm text-text-muted">Aún no has dado acceso a nadie.</p>}
          <ul className="divide-y divide-border">
            {rows?.map(e => (
              <li key={e.id} className="py-2 flex flex-wrap items-center gap-2 text-body-sm">
                <span className="flex-1 min-w-48 truncate text-text">{e.name ? `${e.name} · ` : ''}<span className="text-text-muted">{e.email}</span>{e.uid ? '' : <span className="text-caption text-text-muted"> (aún no ha entrado)</span>}</span>
                {canManage ? (
                  <>
                    <select aria-label={`Relación de ${e.email}`} value={e.relationship} disabled={!!busy} onChange={ev => call(`r-${e.id}`, `${base}/${e.id}`, 'PATCH', { relationship: ev.target.value }, 'Actualizado.')} className={INPUT}>
                      {RELATIONSHIPS.map(r => <option key={r} value={r}>{relationshipLabel(org, r)}</option>)}
                    </select>
                    <select aria-label={`Permiso de ${e.email}`} value={e.role} disabled={!!busy} onChange={ev => call(`p-${e.id}`, `${base}/${e.id}`, 'PATCH', { role: ev.target.value }, 'Actualizado.')} className={INPUT}>
                      {(['viewer', 'signer'] as ExternalRole[]).map(r => <option key={r} value={r}>{EXTERNAL_ROLE_LABEL[r]}</option>)}
                    </select>
                    <Button variant="ghost" size="sm" icon={Trash2} loading={busy === `d-${e.id}`} aria-label={`Quitar acceso a ${e.email}`}
                      onClick={() => { if (window.confirm(`¿Quitar el acceso de ${e.email}? Dejará de ver todo lo compartido.`)) call(`d-${e.id}`, `${base}/${e.id}`, 'DELETE', undefined, 'Acceso retirado.'); }}>Quitar</Button>
                  </>
                ) : (
                  <span className="text-caption text-text-muted">{relationshipLabel(org, e.relationship)} · {EXTERNAL_ROLE_LABEL[e.role]}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
