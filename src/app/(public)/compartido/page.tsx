'use client';

// /compartido — "Compartido conmigo" (phase 4): what Empresas share with this person as client, partner or
// provider. Read-only documents (+ comments), pending signatures and negotiations waiting for them.
// Access by verified email only. Externals never generate and never spend credits.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { onAuthStateChanged, sendEmailVerification, type User } from 'firebase/auth';
import { Building2, FileText, MailCheck, MessageSquare, PenLine, Handshake } from 'lucide-react';
import { auth } from '@/lib/firebase';
import { Button } from '@/components/ui/Button';
import { rememberReturn } from '@/lib/orgs/pending-invite';
import { EXTERNAL_ROLE_LABEL, type ExternalRole } from '@/lib/orgs/externals-core';

interface OrgView {
  orgId: string; orgName: string; relationship: string; role: ExternalRole;
  documents: { id: string; name: string; type: string; sharedAt: string | null; status: string | null }[];
  negotiations: { id: string; title: string; status: string; yourTurn: boolean }[];
  signatures: { id: string; title: string }[];
}
interface Comment { id: string; by: 'external' | 'member'; author: string; text: string; at: string | null }

const NEG_STATUS: Record<string, string> = { en_revision: 'En revisión', cambios_propuestos: 'Cambios propuestos', acordado: 'Acordado', cerrada: 'Cerrada', revocada: 'Retirada', caducada: 'Caducada' };
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function SharedPortalPage() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [orgs, setOrgs] = useState<OrgView[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [, setTick] = useState(0);   // re-render after user.reload() (emailVerified changes in place)

  useEffect(() => {
    if (!auth) { setUser(null); return; }
    return onAuthStateChanged(auth, u => setUser(u));
  }, []);
  useEffect(() => { if (user === null) rememberReturn('/compartido'); }, [user]);

  const authHeader = useCallback(async (fresh = false) => ({ Authorization: `Bearer ${await user!.getIdToken(fresh)}` }), [user]);
  const load = useCallback(async (fresh = false) => {
    if (!user?.emailVerified) return;
    const res = await fetch('/api/shared', { headers: await authHeader(fresh) });
    const d = await res.json().catch(() => ({}));
    if (res.ok) setOrgs(d.orgs ?? []); else setError(d.error ?? 'No se pudo cargar.');
  }, [user, authHeader]);
  useEffect(() => { load().catch(() => setError('No se pudo cargar.')); }, [load]);

  const go = async (key: string, url: string) => {
    setBusy(key); setError('');
    try {
      const res = await fetch(url, { method: 'POST', headers: await authHeader() });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.url) throw new Error(d.error ?? 'No se pudo abrir.');
      window.location.href = d.url;
    } catch (e) { setError((e as Error).message); setBusy(''); }
  };
  const openDoc = async (id: string) => {
    setBusy(`doc-${id}`); setError('');
    try {
      const res = await fetch(`/api/shared/documents/${id}`, { headers: await authHeader() });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo abrir.');
      window.open(d.url, '_blank', 'noopener');
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };

  return (
    <main className="min-h-[70vh] bg-bg px-4 py-10">
      <div className="max-w-3xl mx-auto space-y-6">
        <header className="space-y-1">
          <h1 className="text-h2 font-display text-text-heading">Compartido conmigo</h1>
          <p className="text-body-sm text-text-muted">Lo que las empresas con las que trabajas comparten contigo en Avocat: documentos para revisar, firmas pendientes y negociaciones.</p>
        </header>

        {user === undefined && <p className="text-body-sm text-text-muted">Cargando…</p>}
        {user === null && (
          <div className="bg-surface border border-border rounded-xl p-6 space-y-3">
            <p className="text-body-sm text-text">Entra con el email al que te dieron acceso. Si aún no tienes cuenta, créala gratis: no necesitas ningún plan.</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <Button href="/login" block>Entrar</Button>
              <Button href="/signup?compartido=1" variant="secondary" block>Crear cuenta gratis</Button>
            </div>
          </div>
        )}
        {user && !user.emailVerified && (
          <div className="bg-surface border border-border rounded-xl p-6 space-y-3">
            <p className="text-body-sm text-text">Verifica tu email ({user.email}) para ver lo que te han compartido.</p>
            <div className="flex flex-wrap gap-2">
              <Button icon={MailCheck} loading={busy === 'verify'} onClick={async () => { setBusy('verify'); try { await sendEmailVerification(user); setNotice('Te hemos enviado el email de verificación.'); } catch { setError('Espera un minuto y vuelve a intentarlo.'); } setBusy(''); }}>Enviar email de verificación</Button>
              <Button variant="secondary" onClick={async () => { await user.reload(); setTick(t => t + 1); await load(true); }}>Ya lo he verificado</Button>
            </div>
          </div>
        )}
        {notice && <p role="status" className="text-body-sm text-success-text">{notice}</p>}
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
        {user?.emailVerified && orgs?.length === 0 && (
          <div className="bg-surface border border-border rounded-xl p-6">
            <p className="text-body-sm text-text-muted">Nadie te ha compartido nada todavía con {user.email}. Cuando una empresa lo haga, te avisaremos por email.</p>
          </div>
        )}

        {orgs?.map(o => (
          <section key={o.orgId} aria-labelledby={`org-${o.orgId}`} className="bg-surface border border-border rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-baseline gap-2">
              <Building2 size={18} aria-hidden className="text-accent-text self-center" />
              <h2 id={`org-${o.orgId}`} className="text-h3 text-text-heading">{o.orgName}</h2>
              <span className="text-caption text-text-muted">{o.relationship} · {EXTERNAL_ROLE_LABEL[o.role]}</span>
            </div>

            {o.signatures.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-label uppercase tracking-widest text-text-muted">Pendientes de firma</h3>
                <ul className="divide-y divide-border">
                  {o.signatures.map(s => (
                    <li key={s.id} className="py-2 flex flex-wrap items-center gap-2">
                      <PenLine size={16} aria-hidden className="text-text-muted" />
                      <span className="flex-1 min-w-0 truncate text-body-sm text-text">{s.title}</span>
                      <Button size="sm" loading={busy === `sig-${s.id}`} onClick={() => go(`sig-${s.id}`, `/api/shared/signatures/${s.id}`)}>Firmar</Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {o.negotiations.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-label uppercase tracking-widest text-text-muted">Negociaciones</h3>
                <ul className="divide-y divide-border">
                  {o.negotiations.map(n => (
                    <li key={n.id} className="py-2 flex flex-wrap items-center gap-2">
                      <Handshake size={16} aria-hidden className="text-text-muted" />
                      <span className="flex-1 min-w-0 truncate text-body-sm text-text">{n.title}</span>
                      <span className="text-caption text-text-muted">{n.yourTurn ? 'Te toca revisar' : NEG_STATUS[n.status] ?? n.status}</span>
                      {['en_revision', 'cambios_propuestos', 'acordado'].includes(n.status) && (
                        <Button size="sm" variant={n.yourTurn ? 'primary' : 'secondary'} loading={busy === `neg-${n.id}`} onClick={() => go(`neg-${n.id}`, `/api/shared/negotiations/${n.id}`)}>Abrir</Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-2">
              <h3 className="text-label uppercase tracking-widest text-text-muted">Documentos</h3>
              {o.documents.length === 0 && <p className="text-body-sm text-text-muted">Ningún documento compartido.</p>}
              <ul className="divide-y divide-border">
                {o.documents.map(d => <SharedDoc key={d.id} d={d} busy={busy === `doc-${d.id}`} onOpen={() => openDoc(d.id)} authHeader={authHeader} />)}
              </ul>
            </div>
          </section>
        ))}

        <p className="text-caption text-text-muted text-center">¿Trabajas en una de estas empresas? Pide que te inviten como usuario. <Link href="/precios" className="underline">Conoce Avocat</Link></p>
      </div>
    </main>
  );
}

function SharedDoc({ d, busy, onOpen, authHeader }: { d: OrgView['documents'][number]; busy: boolean; onOpen: () => void; authHeader: () => Promise<Record<string, string>> }) {
  const [open, setOpen] = useState(false);
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const load = async () => {
    const res = await fetch(`/api/shared/documents/${d.id}/comments`, { headers: await authHeader() });
    setComments(res.ok ? (await res.json()).comments : []);
  };
  const send = async () => {
    setSending(true); setErr('');
    try {
      const res = await fetch(`/api/shared/documents/${d.id}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeader()) }, body: JSON.stringify({ text }) });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(r.error ?? 'No se pudo enviar.');
      setComments(r.comments); setText('');
    } catch (e) { setErr((e as Error).message); } finally { setSending(false); }
  };
  return (
    <li className="py-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <FileText size={16} aria-hidden className="text-text-muted" />
        <span className="flex-1 min-w-0 truncate text-body-sm text-text">{d.name}</span>
        <span className="text-caption text-text-muted">{day(d.sharedAt)}</span>
        <Button size="sm" variant="ghost" icon={MessageSquare} aria-expanded={open} onClick={() => { setOpen(o => !o); if (!comments) load(); }}>Comentarios</Button>
        <Button size="sm" variant="secondary" loading={busy} onClick={onOpen}>Ver</Button>
      </div>
      {open && (
        <div className="pl-6 space-y-2">
          {comments === null ? <p className="text-caption text-text-muted">Cargando…</p> : comments.length === 0 ? <p className="text-caption text-text-muted">Sin comentarios. Escribe el primero.</p> : (
            <ul className="space-y-1">
              {comments.map(c => <li key={c.id} className="text-caption"><span className={c.by === 'member' ? 'text-accent-text font-medium' : 'text-text font-medium'}>{c.author}</span><span className="text-text"> — {c.text}</span></li>)}
            </ul>
          )}
          <label className="block text-caption text-text-muted">Tu comentario
            <textarea rows={2} value={text} onChange={e => setText(e.target.value)} maxLength={2000} className="mt-1 w-full bg-bg border border-border-strong rounded-md px-2.5 py-1.5 text-body-sm text-text" />
          </label>
          <Button size="sm" loading={sending} disabled={!text.trim()} onClick={send}>Enviar comentario</Button>
          {err && <p role="alert" className="text-caption text-danger-text">{err}</p>}
        </div>
      )}
    </li>
  );
}
