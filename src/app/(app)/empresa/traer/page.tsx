'use client';

// /empresa/traer — "Trae tu trabajo": the member brings personal clients, cases and documents into the active
// Empresa. Copy by default (the originals stay in Personal); "Todo" preselected for the owner and for people
// on the company's domain (src/lib/orgs/bring-core.ts). Big selections go in rounds of BRING_MAX.

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import { bringClosure, bringCount, bringRounds, type BringMode, type BringSelection, type BringSet } from '@/lib/orgs/bring-core';

interface Inventory {
  org: { id: string; name: string };
  default: 'all' | 'choose';
  promptClosed: boolean;
  clients: { id: string; name: string; brought: boolean; cases: number; documents: number }[];
  cases: { id: string; title: string; clientId: string | null; brought: boolean; documents: number }[];
  documents: { id: string; name: string; caseId: string | null; clientId: string | null; brought: boolean }[];
}
interface Result { clients: number; cases: number; documents: number; copiedInstead: number; filesFailed: number }

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('es-ES')} ${n === 1 ? one : many}`;

export default function BringWorkPage() {
  const { user } = useAppAuth();
  const { org, canWrite } = useSpace();
  const router = useRouter();
  const [inv, setInv] = useState<Inventory | null>(null);
  const [choice, setChoice] = useState<'all' | 'choose'>('all');
  const [picked, setPicked] = useState<{ clients: Set<string>; cases: Set<string>; documents: Set<string> }>({ clients: new Set(), cases: new Set(), documents: new Set() });
  const [clientCases, setClientCases] = useState(true);
  const [mode, setMode] = useState<BringMode>('copy');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<Result | null>(null);

  const headers = useCallback(async () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }), [user]);
  const load = useCallback(async () => {
    if (!org) return;
    try {
      const res = await fetch(`/api/orgs/${org.id}/bring`, { headers: await headers() });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? 'No se pudo cargar tu trabajo personal.');
      setInv(d); setChoice(d.default);
    } catch (e) { setError((e as Error).message); }
  }, [org, headers]);
  useEffect(() => { load(); }, [load]);

  const pending = useMemo(() => inv && {
    clients: inv.clients.filter(c => !c.brought), cases: inv.cases.filter(c => !c.brought), documents: inv.documents.filter(d => !d.brought),
  }, [inv]);
  const loose = useMemo(() => pending?.documents.filter(d => !d.caseId && !d.clientId) ?? [], [pending]);
  const data = useMemo(() => ({ clients: inv?.clients ?? [], cases: inv?.cases ?? [], documents: inv?.documents ?? [] }), [inv]);
  const skip: BringSet = useMemo(() => ({
    clients: new Set(inv?.clients.filter(c => c.brought).map(c => c.id)), cases: new Set(inv?.cases.filter(c => c.brought).map(c => c.id)),
    documents: new Set(inv?.documents.filter(d => d.brought).map(d => d.id)),
  }), [inv]);
  const selection: BringSelection = useMemo(() => choice === 'all' && pending
    ? { clients: pending.clients.map(c => c.id), cases: pending.cases.map(c => c.id), documents: pending.documents.map(d => d.id), clientCases: true }
    : { clients: [...picked.clients], cases: [...picked.cases], documents: [...picked.documents], clientCases }, [choice, pending, picked, clientCases]);
  const summary = useMemo(() => {
    const s = bringClosure(selection, data);
    for (const k of ['clients', 'cases', 'documents'] as const) for (const id of skip[k]) s[k].delete(id);
    return s;
  }, [selection, data, skip]);

  const toggle = (k: 'clients' | 'cases' | 'documents', id: string) => setPicked(p => {
    const next = new Set(p[k]); if (next.has(id)) next.delete(id); else next.add(id);
    return { ...p, [k]: next };
  });

  const bring = async () => {
    if (!org) return;
    setBusy(true); setError('');
    const total: Result = { clients: 0, cases: 0, documents: 0, copiedInstead: 0, filesFailed: 0 };
    try {
      const rounds = bringRounds(selection, data, skip);
      for (let i = 0; i < rounds.length; i++) {
        if (rounds.length > 1) setProgress(`Parte ${i + 1} de ${rounds.length}…`);
        const res = await fetch(`/api/orgs/${org.id}/bring`, { method: 'POST', headers: await headers(), body: JSON.stringify({ action: 'bring', mode, ...rounds[i] }) });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error ?? 'No se pudo traer tu trabajo.');
        for (const k of Object.keys(total) as (keyof Result)[]) total[k] += d.result?.[k] ?? 0;
      }
      setDone(total);
      await load();
    } catch (e) {
      setError(`${(e as Error).message}${total.clients + total.cases + total.documents ? ' Parte de tu trabajo ya está en la empresa; vuelve a intentarlo para el resto.' : ''}`);
      await load();
    } finally { setBusy(false); setProgress(''); }
  };

  const notNow = async () => {
    if (org) await fetch(`/api/orgs/${org.id}/bring`, { method: 'POST', headers: await headers(), body: JSON.stringify({ action: 'dismiss' }) }).catch(() => undefined);
    router.push('/panel');
  };

  if (!org) return <Shell><p className="text-body-sm text-text-muted">Cambia al espacio de una empresa desde tu perfil para traer tu trabajo.</p></Shell>;
  if (!canWrite) return <Shell><p className="text-body-sm text-text-muted">Tu acceso en {org.name} es de lectura; pide a un administrador permiso de edición para traer tu trabajo.</p></Shell>;
  if (!inv && !error) return <Shell><p className="text-body-sm text-text-muted">Cargando tu trabajo personal…</p></Shell>;

  const nothing = pending && pending.clients.length + pending.cases.length + pending.documents.length === 0;
  const count = bringCount(summary);
  const box = 'bg-surface border border-border rounded-lg p-4 space-y-3';
  const check = 'flex items-start gap-2 text-body-sm text-text';

  return (
    <Shell>
      {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
      {done && (
        <div role="status" className="rounded-lg border border-border bg-success-subtle px-4 py-3 text-body-sm text-success-text space-y-1">
          <p>Listo: {plural(done.clients, 'cliente', 'clientes')}, {plural(done.cases, 'caso', 'casos')} y {plural(done.documents, 'documento', 'documentos')} ya están en {org.name}.</p>
          {done.copiedInstead > 0 && <p>{plural(done.copiedInstead, 'documento con firma, contrato o negociación se ha copiado', 'documentos con firma, contrato o negociación se han copiado')} en lugar de moverse: su historial sigue en tu espacio Personal.</p>}
          {done.filesFailed > 0 && <p>{plural(done.filesFailed, 'archivo no se pudo copiar', 'archivos no se pudieron copiar')}; el documento enlaza al archivo original.</p>}
          <p><Link href="/clients" className="underline">Ver clientes</Link> · <Link href="/cases" className="underline">Ver casos</Link> · <Link href="/documents" className="underline">Ver documentos</Link></p>
        </div>
      )}
      {inv && (
        <>
          <p className="text-body-sm text-text">
            Lleva a <strong>{org.name}</strong> los clientes, casos y documentos de tu espacio Personal. Lo que traigas lo verán los miembros de la empresa según su acceso, y se queda en la empresa si un día la dejas.
          </p>
          {nothing ? (
            <p className="text-body-sm text-text-muted">No te queda nada por traer: todo tu trabajo personal ya está en {org.name}.</p>
          ) : (
            <>
              <fieldset className={box}>
                <legend className="sr-only">Qué traer</legend>
                <label className={check}><input type="radio" name="what" checked={choice === 'all'} onChange={() => setChoice('all')} className="mt-1" />
                  <span><strong>Todo</strong><span className="block text-caption text-text-muted">{plural(pending!.clients.length, 'cliente', 'clientes')}, {plural(pending!.cases.length, 'caso', 'casos')} y {plural(pending!.documents.length, 'documento', 'documentos')}.</span></span>
                </label>
                <label className={check}><input type="radio" name="what" checked={choice === 'choose'} onChange={() => setChoice('choose')} className="mt-1" />
                  <span><strong>Elegir</strong><span className="block text-caption text-text-muted">Marca lo que quieres traer. Un caso trae su cliente y sus documentos.</span></span>
                </label>
              </fieldset>

              {choice === 'choose' && (
                <div className={box}>
                  {inv.clients.length > 0 && (
                    <section aria-labelledby="b-cl" className="space-y-1.5">
                      <h2 id="b-cl" className="text-small font-medium text-text-heading">Clientes</h2>
                      <label className="flex items-center gap-2 text-caption text-text-muted"><input type="checkbox" checked={clientCases} onChange={e => setClientCases(e.target.checked)} /> Traer también los casos de los clientes que marques</label>
                      {inv.clients.map(c => (
                        <label key={c.id} className={check}>
                          <input type="checkbox" disabled={c.brought} checked={c.brought || picked.clients.has(c.id)} onChange={() => toggle('clients', c.id)} className="mt-1" />
                          <span>{c.name}<span className="block text-caption text-text-muted">{c.brought ? 'Ya en la empresa' : `${plural(c.cases, 'caso', 'casos')} · ${plural(c.documents, 'documento', 'documentos')}`}</span></span>
                        </label>
                      ))}
                    </section>
                  )}
                  {inv.cases.length > 0 && (
                    <section aria-labelledby="b-ca" className="space-y-1.5 pt-2">
                      <h2 id="b-ca" className="text-small font-medium text-text-heading">Casos</h2>
                      {inv.cases.map(c => (
                        <label key={c.id} className={check}>
                          <input type="checkbox" disabled={c.brought} checked={c.brought || picked.cases.has(c.id)} onChange={() => toggle('cases', c.id)} className="mt-1" />
                          <span>{c.title}<span className="block text-caption text-text-muted">{c.brought ? 'Ya en la empresa' : plural(c.documents, 'documento', 'documentos')}</span></span>
                        </label>
                      ))}
                    </section>
                  )}
                  {loose.length > 0 && (
                    <section aria-labelledby="b-do" className="space-y-1.5 pt-2">
                      <h2 id="b-do" className="text-small font-medium text-text-heading">Documentos sin caso ni cliente</h2>
                      {loose.map(d => (
                        <label key={d.id} className={check}>
                          <input type="checkbox" checked={picked.documents.has(d.id)} onChange={() => toggle('documents', d.id)} className="mt-1" />
                          <span className="break-all">{d.name}</span>
                        </label>
                      ))}
                    </section>
                  )}
                </div>
              )}

              <fieldset className={box}>
                <legend className="sr-only">Cómo traerlo</legend>
                <label className={check}><input type="radio" name="mode" checked={mode === 'copy'} onChange={() => setMode('copy')} className="mt-1" />
                  <span><strong>Copiar</strong> (recomendado)<span className="block text-caption text-text-muted">Se crea una copia en la empresa; tus originales siguen en tu espacio Personal.</span></span>
                </label>
                <label className={check}><input type="radio" name="mode" checked={mode === 'move'} onChange={() => setMode('move')} className="mt-1" />
                  <span><strong>Mover</strong><span className="block text-caption text-text-muted">Dejan tu espacio Personal y pasan a ser de la empresa. Los documentos con firma, contrato o negociación se copian.</span></span>
                </label>
              </fieldset>

              <p className="text-body-sm text-text">
                {count === 0 ? 'Marca al menos un elemento.'
                  : <>Traerás {plural(summary.clients.size, 'cliente', 'clientes')}, {plural(summary.cases.size, 'caso', 'casos')} y {plural(summary.documents.size, 'documento', 'documentos')} a {org.name}.</>}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button loading={busy} disabled={count === 0} onClick={bring}>{mode === 'move' ? 'Mover' : 'Copiar'} a {org.name}</Button>
                {!inv.promptClosed && <Button variant="ghost" disabled={busy} onClick={notNow}>Ahora no</Button>}
              </div>
              {progress && <p role="status" className="text-caption text-text-muted">{progress}</p>}
            </>
          )}
        </>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Traer mi trabajo" subtitle="De tu espacio Personal a la empresa" />
      <div className="p-4 md:p-6 max-w-3xl space-y-4 overflow-auto">{children}</div>
    </div>
  );
}
