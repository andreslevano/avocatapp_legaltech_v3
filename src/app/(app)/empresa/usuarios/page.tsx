'use client';

// /empresa/usuarios — Usuarios y accesos (owner/admin of the active Empresa): members (role, scope, monthly
// credit limit, remove), invites by email, domain requests ("Únete a…", admin approves), seats, settings.
// Every change goes through /api/orgs/{orgId}/… (checked server-side).

import { useCallback, useEffect, useState } from 'react';
import { Building2, Copy, Mail, Trash2, UserPlus } from 'lucide-react';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import { ROLE_LABEL, SCOPE_LABEL, type OrgRole, type OrgScope } from '@/lib/orgs/core';

interface MemberRow { uid: string; email: string; name: string | null; role: OrgRole; scope: OrgScope; status: string; monthlyCreditLimit: number | null }
interface InviteRow { id: string; email: string; role: OrgRole; scope: OrgScope; expiresAt: number }
interface ProposalRow { uid: string; email: string; name: string | null }
interface Data {
  org: { id: string; name: string; planTier: string; domains: string[]; labels: Record<string, string> };
  me: { uid: string; role: OrgRole };
  members: MemberRow[]; invites: InviteRow[]; proposals: ProposalRow[];
  seats: { used: number; limit: number; included: number; extra: number; max: number | null; canInvite: boolean; reason: 'buy_seat' | 'tier_max' | null; extraPrice: string };
}

const INPUT = 'bg-bg border border-border-strong rounded-md px-2.5 py-1.5 text-body-sm text-text focus:border-accent-border';
const ASSIGNABLE: OrgRole[] = ['admin', 'editor', 'viewer'];
const days = (ms: number) => Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000));

export default function OrgUsersPage() {
  const { user } = useAppAuth();
  const { org, canManage } = useSpace();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [invite, setInvite] = useState({ email: '', role: 'editor' as OrgRole, scope: 'all' as OrgScope });
  const [lastLink, setLastLink] = useState<string | null>(null);
  const [settings, setSettings] = useState({ name: '', domains: '', clients: '', partners: '', providers: '' });

  const headers = useCallback(async () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }), [user]);
  const base = org ? `/api/orgs/${org.id}` : '';

  const load = useCallback(async () => {
    if (!base) return;
    try {
      const res = await fetch(`${base}/members`, { headers: await headers() });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? 'No se pudo cargar.');
      setData(d);
      setSettings({ name: d.org.name, domains: d.org.domains.join(', '), clients: d.org.labels.clients ?? '', partners: d.org.labels.partners ?? '', providers: d.org.labels.providers ?? '' });
    } catch (e) { setError((e as Error).message); }
  }, [base, headers]);
  useEffect(() => { if (canManage) load(); }, [canManage, load]);

  const call = async (key: string, path: string, method: string, body?: unknown, ok?: string) => {
    setBusy(key); setError(''); setNotice('');
    try {
      const res = await fetch(`${base}${path}`, { method, headers: await headers(), ...(body ? { body: JSON.stringify(body) } : {}) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo guardar.');
      if (ok) setNotice(ok);
      await load();
      return d;
    } catch (e) { setError((e as Error).message); return null; }
    finally { setBusy(''); }
  };

  if (!org || !canManage) {
    return (
      <div className="flex flex-col h-full">
        <AppHeader title="Usuarios y accesos" />
        <p className="p-6 text-body-sm text-text-muted">
          {org ? 'Solo los administradores de la empresa gestionan usuarios y accesos.' : 'Cambia al espacio de tu empresa para gestionar sus usuarios.'}
        </p>
      </div>
    );
  }

  const sendInvite = async () => {
    const d = await call('invite', '/invites', 'POST', invite);
    if (d?.invite) {
      setInvite(i => ({ ...i, email: '' }));
      setLastLink(d.invite.emailed ? null : d.invite.link);
      setNotice(d.invite.emailed ? `Invitación enviada a ${d.invite.email}.` : 'Invitación creada. No pudimos enviar el email: copia el enlace y compártelo.');
    }
  };

  const seats = data?.seats;
  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Usuarios y accesos" subtitle={data ? `${data.org.name} · ${seats!.used} de ${seats!.limit} usuarios` : undefined} />
      <div className="p-4 md:p-6 max-w-4xl space-y-6 overflow-auto">
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
        {notice && <p role="status" className="text-body-sm text-success-text">{notice}</p>}
        {!data && !error && <p className="text-body-sm text-text-muted">Cargando…</p>}

        {data && (
          <>
            {/* Seats */}
            <section aria-labelledby="seats-h" className="bg-surface border border-border rounded-lg p-4 space-y-2">
              <h2 id="seats-h" className="text-h4 text-text-heading">Usuarios del plan</h2>
              <p className="text-body-sm text-text">
                {seats!.used} de {seats!.limit} plazas ocupadas ({seats!.included} incluidas{seats!.extra ? ` + ${seats!.extra} extra` : ''}{seats!.max ? `, máximo ${seats!.max}` : ''}). Las invitaciones pendientes ocupan plaza.
              </p>
              {!seats!.canInvite && (
                <p className="text-body-sm text-warning-text">
                  {seats!.reason === 'tier_max'
                    ? 'Has llegado al máximo de usuarios de tu plan. Habla con ventas para ampliarlo.'
                    : `No quedan plazas libres. Cada usuario extra cuesta ${seats!.extraPrice}. Escríbenos para añadirlo.`}
                  {' '}<a href="/contacto?motivo=empresa" className="text-accent-text underline">Hablar con ventas</a>
                </p>
              )}
            </section>

            {/* Invite */}
            <section aria-labelledby="invite-h" className="bg-surface border border-border rounded-lg p-4 space-y-3">
              <h2 id="invite-h" className="text-h4 text-text-heading">Invitar por email</h2>
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex-1 min-w-56 text-caption text-text-muted">Email
                  <input type="email" value={invite.email} onChange={e => setInvite(i => ({ ...i, email: e.target.value }))} placeholder="nombre@empresa.es" className={`${INPUT} w-full mt-1`} />
                </label>
                <label className="text-caption text-text-muted">Rol
                  <select value={invite.role} onChange={e => setInvite(i => ({ ...i, role: e.target.value as OrgRole }))} className={`${INPUT} block mt-1`}>
                    {ASSIGNABLE.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                </label>
                <label className="text-caption text-text-muted">Alcance
                  <select value={invite.scope} onChange={e => setInvite(i => ({ ...i, scope: e.target.value as OrgScope }))} className={`${INPUT} block mt-1`}>
                    {(['all', 'assigned'] as OrgScope[]).map(s => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
                  </select>
                </label>
                <Button icon={UserPlus} loading={busy === 'invite'} disabled={!invite.email.trim() || !seats!.canInvite} onClick={sendInvite}>Invitar</Button>
              </div>
              <p className="text-caption text-text-muted">Solo para tu equipo: ocupa plaza y gasta créditos de la empresa. Para clientes, partners o proveedores usa <a href="/empresa/externos" className="text-accent-text underline">Externos</a> (no ocupan plaza y solo ven lo que compartes).</p>
              <p className="text-caption text-text-muted">Editor: crea y edita. Lector: solo consulta. Administrador: además gestiona usuarios y créditos. «Solo casos asignados» limita casos, documentos, contratos y firmas a los que le asignes.</p>
              {lastLink && (
                <div className="flex items-center gap-2">
                  <input readOnly value={lastLink} aria-label="Enlace de invitación" className={`${INPUT} flex-1 font-mono text-caption`} />
                  <Button variant="secondary" size="sm" icon={Copy} onClick={() => navigator.clipboard?.writeText(lastLink).then(() => setNotice('Enlace copiado.'))}>Copiar</Button>
                </div>
              )}
              {data.invites.length > 0 && (
                <ul className="divide-y divide-border border-t border-border">
                  {data.invites.map(i => (
                    <li key={i.id} className="py-2 flex flex-wrap items-center gap-2 text-body-sm">
                      <Mail size={14} aria-hidden className="text-text-muted" />
                      <span className="flex-1 min-w-0 truncate text-text">{i.email}</span>
                      <span className="text-caption text-text-muted">{ROLE_LABEL[i.role]} · caduca en {days(i.expiresAt)} días</span>
                      <Button variant="ghost" size="sm" loading={busy === `rev-${i.id}`} onClick={() => call(`rev-${i.id}`, `/invites/${i.id}`, 'DELETE', undefined, 'Invitación retirada.')}>Retirar</Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* People of the org's verified domains already in Avocat */}
            <DomainDirectory base={base} headers={headers} canInvite={seats!.canInvite} free={Math.max(0, seats!.limit - seats!.used)}
              onInvited={async msg => { setNotice(msg); await load(); }} onError={setError} />

            {/* Domain requests */}
            {data.proposals.length > 0 && (
              <section aria-labelledby="prop-h" className="bg-surface border border-accent-border rounded-lg p-4 space-y-2">
                <h2 id="prop-h" className="text-h4 text-text-heading">Solicitudes para unirse</h2>
                <p className="text-caption text-text-muted">Personas con un email de vuestro dominio que piden entrar. Nadie entra sin tu aprobación.</p>
                <ul className="divide-y divide-border">
                  {data.proposals.map(p => (
                    <li key={p.uid} className="py-2 flex flex-wrap items-center gap-2 text-body-sm">
                      <span className="flex-1 min-w-0 truncate text-text">{p.name ? `${p.name} · ` : ''}{p.email}</span>
                      <Button variant="secondary" size="sm" loading={busy === `dec-${p.uid}`} onClick={() => call(`dec-${p.uid}`, `/proposals/${p.uid}`, 'POST', { approve: false }, 'Solicitud rechazada.')}>Rechazar</Button>
                      <Button size="sm" loading={busy === `app-${p.uid}`} disabled={!seats!.canInvite} onClick={() => call(`app-${p.uid}`, `/proposals/${p.uid}`, 'POST', { approve: true, role: 'editor', scope: 'all' }, 'Usuario añadido como editor.')}>Aprobar como editor</Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Members */}
            <section aria-labelledby="members-h" className="bg-surface border border-border rounded-lg p-4 space-y-2">
              <h2 id="members-h" className="text-h4 text-text-heading">Usuarios</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-body-sm">
                  <thead>
                    <tr className="text-left text-caption text-text-muted">
                      <th scope="col" className="py-2 pr-3 font-medium">Persona</th>
                      <th scope="col" className="py-2 pr-3 font-medium">Rol</th>
                      <th scope="col" className="py-2 pr-3 font-medium">Alcance</th>
                      <th scope="col" className="py-2 pr-3 font-medium">Límite mensual de créditos</th>
                      <th scope="col" className="py-2 font-medium"><span className="sr-only">Acciones</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.members.map(m => {
                      const owner = m.role === 'owner';
                      return (
                        <tr key={m.uid}>
                          <td className="py-2 pr-3 min-w-44">
                            <span className="block text-text truncate">{m.name || m.email}</span>
                            {m.name && <span className="block text-caption text-text-muted truncate">{m.email}</span>}
                          </td>
                          <td className="py-2 pr-3">
                            {owner ? <span className="text-text-muted">{ROLE_LABEL.owner}</span> : (
                              <select aria-label={`Rol de ${m.email}`} value={m.role} disabled={!!busy} onChange={e => call(`role-${m.uid}`, `/members/${m.uid}`, 'PATCH', { role: e.target.value }, 'Rol actualizado.')} className={INPUT}>
                                {ASSIGNABLE.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                              </select>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            {owner ? <span className="text-text-muted">{SCOPE_LABEL.all}</span> : (
                              <select aria-label={`Alcance de ${m.email}`} value={m.scope} disabled={!!busy} onChange={e => call(`scope-${m.uid}`, `/members/${m.uid}`, 'PATCH', { scope: e.target.value }, 'Alcance actualizado.')} className={INPUT}>
                                {(['all', 'assigned'] as OrgScope[]).map(s => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
                              </select>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            <LimitInput value={m.monthlyCreditLimit} label={`Límite de ${m.email}`} disabled={!!busy}
                              onSave={v => call(`lim-${m.uid}`, `/members/${m.uid}`, 'PATCH', { monthlyCreditLimit: v }, 'Límite actualizado.')} />
                          </td>
                          <td className="py-2 text-right">
                            {!owner && (
                              <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Quitar a ${m.email}`} loading={busy === `rm-${m.uid}`}
                                onClick={() => { if (window.confirm(`¿Quitar a ${m.email} de la empresa? Conserva su espacio personal; los datos de la empresa se quedan en la empresa.`)) call(`rm-${m.uid}`, `/members/${m.uid}`, 'DELETE', undefined, 'Usuario quitado.'); }}>
                                Quitar
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Settings */}
            <section aria-labelledby="settings-h" className="bg-surface border border-border rounded-lg p-4 space-y-3">
              <h2 id="settings-h" className="text-h4 text-text-heading flex items-center gap-2"><Building2 size={16} aria-hidden /> Empresa</h2>
              <label className="block text-caption text-text-muted">Nombre
                <input value={settings.name} onChange={e => setSettings(s => ({ ...s, name: e.target.value }))} className={`${INPUT} w-full mt-1`} />
              </label>
              <label className="block text-caption text-text-muted">Dominios de email (separados por comas)
                <input value={settings.domains} onChange={e => setSettings(s => ({ ...s, domains: e.target.value }))} placeholder="empresa.es" className={`${INPUT} w-full mt-1`} />
                <span className="block mt-1">Quien entre con un email de estos dominios verá «Únete a {data.org.name}» y podrá pedir acceso. Nunca dominios públicos como gmail.com.</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(['clients', 'partners', 'providers'] as const).map(k => (
                  <label key={k} className="text-caption text-text-muted">Nombre para «{({ clients: 'Clientes', partners: 'Partners', providers: 'Proveedores' })[k]}»
                    <input value={settings[k]} onChange={e => setSettings(s => ({ ...s, [k]: e.target.value }))} className={`${INPUT} w-full mt-1`} />
                  </label>
                ))}
              </div>
              <Button variant="secondary" loading={busy === 'settings'} onClick={() => call('settings', '', 'PATCH', {
                name: settings.name,
                domains: settings.domains.split(',').map(s => s.trim()).filter(Boolean),
                labels: { clients: settings.clients, partners: settings.partners, providers: settings.providers },
              }, 'Cambios guardados.')}>Guardar</Button>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

function LimitInput({ value, label, disabled, onSave }: { value: number | null; label: string; disabled: boolean; onSave: (v: number | null) => void }) {
  const [v, setV] = useState(value === null ? '' : String(value));
  useEffect(() => { setV(value === null ? '' : String(value)); }, [value]);
  const dirty = v !== (value === null ? '' : String(value));
  return (
    <div className="flex items-center gap-1.5">
      <input type="number" min={0} inputMode="numeric" aria-label={label} value={v} placeholder="Sin límite" onChange={e => setV(e.target.value)} className={`${INPUT} w-28`} />
      {dirty && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onSave(v.trim() === '' ? null : Number(v))}>Guardar</Button>}
    </div>
  );
}

function DomainDirectory({ base, headers, canInvite, free, onInvited, onError }: {
  base: string; headers: () => Promise<Record<string, string>>; canInvite: boolean; free: number;
  onInvited: (msg: string) => Promise<void>; onError: (m: string) => void;
}) {
  const [data, setData] = useState<{ domains: string[]; people: { email: string; name: string | null }[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const res = await fetch(`${base}/directory`, { headers: await headers() });
    const d = await res.json().catch(() => ({}));
    if (res.ok) setData(d); else onError(d.error ?? 'No se pudo cargar.');
  }, [base, headers, onError]);
  useEffect(() => { if (open && !data) load(); }, [open, data, load]);

  const invite = async (emails: string[]) => {
    setBusy(emails.length > 1 ? 'all' : emails[0]);
    let ok = 0; let last = '';
    for (const email of emails) {
      const res = await fetch(`${base}/invites`, { method: 'POST', headers: await headers(), body: JSON.stringify({ email, role: 'editor', scope: 'all' }) });
      if (res.ok) ok++; else { last = (await res.json().catch(() => ({}))).error ?? 'No se pudo invitar.'; break; }
    }
    setBusy('');
    setData(d => d && { ...d, people: d.people.filter(p => !emails.slice(0, ok).includes(p.email)) });
    if (last) onError(ok ? `${ok} invitaciones enviadas. ${last}` : last);
    else await onInvited(ok === 1 ? `Invitación enviada a ${emails[0]}.` : `${ok} invitaciones enviadas.`);
  };

  return (
    <section aria-labelledby="dir-h" className="bg-surface border border-border rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="dir-h" className="text-h4 text-text-heading">Personas de tu dominio en Avocat</h2>
        <Button variant="secondary" size="sm" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Ocultar' : 'Ver personas'}</Button>
      </div>
      <p className="text-caption text-text-muted">
        Cuentas de Avocat con email verificado de los dominios de tu empresa que aún no están en ella. Al invitarlas reciben un email y se unen solo si aceptan; su espacio personal no cambia.
      </p>
      {open && !data && <p className="text-body-sm text-text-muted">Cargando…</p>}
      {open && data && data.domains.length === 0 && (
        <p className="text-body-sm text-text-muted">Tu empresa no tiene dominios verificados por Avocat. Escríbenos para añadirlos.</p>
      )}
      {open && data && data.domains.length > 0 && data.people.length === 0 && (
        <p className="text-body-sm text-text-muted">No hay más personas con email de {data.domains.map(d => `@${d}`).join(', ')} en Avocat.</p>
      )}
      {open && data && data.people.length > 0 && (
        <>
          <ul className="divide-y divide-border border-t border-border">
            {data.people.map(p => (
              <li key={p.email} className="py-2 flex flex-wrap items-center gap-2 text-body-sm">
                <span className="flex-1 min-w-0 truncate text-text">{p.name ? `${p.name} · ` : ''}<span className="text-text-muted">{p.email}</span></span>
                <Button size="sm" variant="secondary" icon={UserPlus} disabled={!canInvite || !!busy} loading={busy === p.email} onClick={() => invite([p.email])}>Invitar</Button>
              </li>
            ))}
          </ul>
          {data.people.length > 1 && (
            <Button size="sm" disabled={!canInvite || !!busy || free === 0} loading={busy === 'all'} onClick={() => invite(data.people.slice(0, free).map(p => p.email))}>
              {free >= data.people.length ? `Invitar a todos (${data.people.length})` : `Invitar a los primeros ${free} (plazas libres)`}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
