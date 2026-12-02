'use client';

// "Trae tu trabajo" banner (company space): shown to members who can edit while they still have personal
// clients, cases or documents not yet in the company and haven't closed it. Links to /empresa/traer.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FolderInput, X } from 'lucide-react';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';

interface Inv { default: 'all' | 'choose'; promptClosed: boolean; clients: { brought: boolean }[]; cases: { brought: boolean }[]; documents: { brought: boolean }[] }

export default function BringWorkBanner() {
  const { user } = useAppAuth();
  const { org, canWrite } = useSpace();
  const path = usePathname();
  const [left, setLeft] = useState<{ clients: number; cases: number; documents: number; all: boolean } | null>(null);

  useEffect(() => {
    setLeft(null);
    if (!org || !canWrite) return;
    let alive = true;
    (async () => {
      const res = await fetch(`/api/orgs/${org.id}/bring`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      if (!res.ok) return;
      const d = await res.json() as Inv;
      const n = (xs: { brought: boolean }[]) => xs.filter(x => !x.brought).length;
      const l = { clients: n(d.clients), cases: n(d.cases), documents: n(d.documents), all: d.default === 'all' };
      if (alive && !d.promptClosed && l.clients + l.cases + l.documents > 0) setLeft(l);
    })().catch(() => undefined);
    return () => { alive = false; };
  }, [org, canWrite, user]);

  if (!org || !left || path?.startsWith('/empresa/traer')) return null;

  const close = async () => {
    setLeft(null);
    await fetch(`/api/orgs/${org.id}/bring`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }, body: JSON.stringify({ action: 'dismiss' }),
    }).catch(() => undefined);
  };
  const parts = [left.clients && `${left.clients} ${left.clients === 1 ? 'cliente' : 'clientes'}`, left.cases && `${left.cases} ${left.cases === 1 ? 'caso' : 'casos'}`, left.documents && `${left.documents} ${left.documents === 1 ? 'documento' : 'documentos'}`].filter(Boolean);

  return (
    <div role="region" aria-label="Traer tu trabajo a la empresa" className="mx-4 mt-3 md:mx-6 rounded-lg border border-accent-border bg-accent-subtle px-4 py-3 flex flex-wrap items-center gap-3">
      <FolderInput size={18} aria-hidden className="text-accent-text flex-shrink-0" />
      <p className="flex-1 min-w-48 text-body-sm text-text">
        Tu trabajo personal ({parts.join(', ')}) sigue en tu espacio Personal.{' '}
        {left.all ? <>¿Lo traes a <strong>{org.name}</strong>?</> : <>Puedes traer lo que quieras a <strong>{org.name}</strong>.</>}
      </p>
      <Link href="/empresa/traer" className="px-3 py-1.5 rounded-md bg-accent text-text-on-accent text-body-sm font-medium hover:bg-accent-hover">
        {left.all ? 'Traer mi trabajo' : 'Elegir qué traer'}
      </Link>
      <button type="button" onClick={close} aria-label="Ahora no" className="p-1 rounded-md text-text-muted hover:text-text">
        <X size={16} aria-hidden />
      </button>
    </div>
  );
}
