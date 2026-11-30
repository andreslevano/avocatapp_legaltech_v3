'use client';

// "Compartir con externos" (phase 4) — Empresa space only: choose which externals (clients, partners,
// providers) see this document / negotiation in their portal, and (documents) read and answer their comments.
// Renders nothing in the personal space.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { MessageSquare, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useOptionalAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import { EXTERNAL_ROLE_LABEL, relationshipLabel, type External } from '@/lib/orgs/externals-core';

interface Comment { id: string; by: 'external' | 'member'; author: string; text: string; at: string | null }

export default function ExternalSharePanel({ kind, id }: { kind: 'document' | 'negotiation'; id: string }) {
  const auth = useOptionalAppAuth();
  const { org, canWrite, canManage } = useSpace();
  const [externals, setExternals] = useState<External[] | null>(null);
  const [shared, setShared] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [comments, setComments] = useState<Comment[]>([]);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');

  const headers = useCallback(async () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${await auth!.user.getIdToken()}` }), [auth]);
  const load = useCallback(async () => {
    if (!org || !auth) return;
    const h = await headers();
    const [ex, st, cm] = await Promise.all([
      fetch(`/api/orgs/${org.id}/externals`, { headers: h }).then(r => (r.ok ? r.json() : { externals: [] })),
      fetch(`/api/orgs/${org.id}/share?kind=${kind}&id=${encodeURIComponent(id)}`, { headers: h }).then(r => (r.ok ? r.json() : { emails: [] })),
      kind === 'document' ? fetch(`/api/orgs/${org.id}/documents/${encodeURIComponent(id)}/comments`, { headers: h }).then(r => (r.ok ? r.json() : { comments: [] })) : Promise.resolve({ comments: [] }),
    ]);
    setExternals(ex.externals ?? []);
    setShared(st.emails ?? []);
    setPicked((ex.externals as External[] ?? []).filter(e => (st.emails ?? []).includes(e.email)).map(e => e.id));
    setComments(cm.comments ?? []);
  }, [org, auth, headers, kind, id]);
  useEffect(() => { setMsg(''); load().catch(() => undefined); }, [load]);

  if (!org || !auth || !canWrite) return null;

  const save = async () => {
    setBusy('save'); setMsg('');
    try {
      const res = await fetch(`/api/orgs/${org.id}/share`, { method: 'POST', headers: await headers(), body: JSON.stringify({ kind, id, externalIds: picked }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo compartir.');
      setShared(d.emails ?? []); setOpen(false);
      setMsg(d.emails?.length ? 'Compartido. Les hemos avisado por email.' : 'Ya no se comparte con nadie.');
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  };
  const sendReply = async () => {
    if (!reply.trim()) return;
    setBusy('reply');
    try {
      const res = await fetch(`/api/orgs/${org.id}/documents/${encodeURIComponent(id)}/comments`, { method: 'POST', headers: await headers(), body: JSON.stringify({ text: reply }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setComments(d.comments ?? []); setReply(''); } else setMsg(d.error ?? 'No se pudo enviar.');
    } finally { setBusy(''); }
  };

  const names = externals?.filter(e => shared.includes(e.email)).map(e => e.name || e.email) ?? [];
  return (
    <div className="border border-border rounded-lg p-3 space-y-2">
      <div className="flex items-center gap-2">
        <Share2 size={14} aria-hidden className="text-text-muted" />
        <p className="flex-1 min-w-0 text-caption text-text-muted truncate">
          {names.length ? <>Compartido con {names.join(', ')}</> : 'No compartido con externos'}
        </p>
        <Button size="sm" variant="secondary" aria-expanded={open} onClick={() => setOpen(o => !o)}>Compartir</Button>
      </div>
      {open && (
        <div className="space-y-2">
          {externals?.length === 0 ? (
            <p className="text-caption text-text-muted">
              Aún no hay externos con acceso al portal.{' '}
              {canManage ? <Link href="/empresa/externos" className="text-accent-text underline">Añade clientes, partners o proveedores</Link> : 'Pide a un administrador que los añada.'}
            </p>
          ) : (
            <fieldset className="space-y-1">
              <legend className="sr-only">Externos que verán {kind === 'document' ? 'este documento' : 'esta negociación'}</legend>
              {externals?.map(e => (
                <label key={e.id} className="flex items-center gap-2 text-body-sm text-text">
                  <input type="checkbox" checked={picked.includes(e.id)} onChange={ev => setPicked(p => ev.target.checked ? [...p, e.id] : p.filter(x => x !== e.id))} />
                  <span className="min-w-0 truncate">{e.name || e.email}</span>
                  <span className="text-caption text-text-muted">{relationshipLabel(org, e.relationship)} · {EXTERNAL_ROLE_LABEL[e.role]}</span>
                </label>
              ))}
            </fieldset>
          )}
          {!!externals?.length && <Button size="sm" loading={busy === 'save'} onClick={save}>Guardar</Button>}
        </div>
      )}
      {kind === 'document' && (comments.length > 0 || shared.length > 0) && (
        <div className="pt-2 border-t border-border space-y-2">
          <p className="text-caption font-medium text-text-muted flex items-center gap-1.5"><MessageSquare size={14} aria-hidden /> Comentarios de externos</p>
          {comments.length === 0 && <p className="text-caption text-text-muted">Sin comentarios.</p>}
          <ul className="space-y-1.5">
            {comments.map(c => (
              <li key={c.id} className="text-caption">
                <span className={c.by === 'external' ? 'text-accent-text font-medium' : 'text-text font-medium'}>{c.author}</span>
                <span className="text-text"> — {c.text}</span>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <input value={reply} onChange={e => setReply(e.target.value)} placeholder="Responder…" aria-label="Responder a los externos"
              className="flex-1 min-w-0 bg-bg border border-border-strong rounded-md px-2.5 py-1.5 text-body-sm text-text" />
            <Button size="sm" variant="secondary" loading={busy === 'reply'} disabled={!reply.trim()} onClick={sendReply}>Enviar</Button>
          </div>
        </div>
      )}
      {msg && <p role="status" className="text-caption text-text-muted">{msg}</p>}
    </div>
  );
}
