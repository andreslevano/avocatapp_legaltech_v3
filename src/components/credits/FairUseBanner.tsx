'use client';

// D7: Abogado at ≥ 80 % of the month's 600 credits. Dismissible for the session.
import { useState } from 'react';
import Link from 'next/link';
import type { User } from 'firebase/auth';
import { Gauge, X } from 'lucide-react';
import { useCredits } from '@/lib/credits/client';

export default function FairUseBanner({ user }: { user: User }) {
  const c = useCredits(user);
  const [hidden, setHidden] = useState(() => {
    try { return sessionStorage.getItem('avocat_fairuse_hidden') === '1'; } catch { return false; }
  });
  if (!c.visible || !c.warn || hidden) return null;
  const hide = () => { setHidden(true); try { sessionStorage.setItem('avocat_fairuse_hidden', '1'); } catch { /* private mode */ } };
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 bg-warning-subtle border-b border-border text-body-sm text-warning-text">
      <Gauge size={16} aria-hidden className="shrink-0" />
      <span>Has usado el 80 % de tus créditos de este mes. Puedes pasarte hasta un 20 % más; después necesitarás un pack o un plan superior.</span>
      <Link href="/precios" className="font-medium underline underline-offset-2">Ver opciones</Link>
      <button onClick={hide} aria-label="Ocultar aviso" className="ml-auto p-1 rounded-sm hover:bg-surface-muted"><X size={14} aria-hidden /></button>
    </div>
  );
}
