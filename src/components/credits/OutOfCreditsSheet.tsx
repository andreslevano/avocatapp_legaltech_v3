'use client';

// "Sin créditos" — opened by handleOutOfCredits() whenever a charged action is refused (enforce mode).
// Offers the 30-credit pack (when its Stripe price exists) and the plans page. Mounted once in the shell.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { User } from 'firebase/auth';
import { Coins } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ModalShell } from '@/components/documents/modals';
import { onOutOfCredits, useCredits, type OutOfCredits } from '@/lib/credits/client';
import { PACK_CREDITS, PACK_PRICES, formatPrice } from '@/lib/pricing';

export default function OutOfCreditsSheet({ user }: { user: User }) {
  const [info, setInfo] = useState<OutOfCredits | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const c = useCredits(user);

  useEffect(() => onOutOfCredits(i => { setInfo(i); setError(''); }), []);
  useEffect(() => {
    if (!info) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setInfo(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [info]);
  if (!info) return null;

  const buyPack = async () => {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ item: 'pack30', country: 'ES', interval: 'monthly' }),
      });
      const r = await res.json().catch(() => ({})) as { url?: string };
      if (r.url) { window.location.href = r.url; return; }
      setError('Los packs de créditos estarán disponibles muy pronto.');
    } catch { setError('No se pudo abrir el pago. Inténtalo de nuevo.'); }
    setBusy(false);
  };

  return (
    <ModalShell title="Te has quedado sin créditos" onClose={() => setInfo(null)} sheetOnMobile>
      <div className="flex gap-3">
        <div className="shrink-0 w-10 h-10 rounded-full bg-accent-subtle text-accent-text flex items-center justify-center"><Coins size={18} aria-hidden /></div>
        <p className="text-body-sm text-text-muted">
          {info.cost ? `Esta acción necesita ${info.cost} ${info.cost === 1 ? 'crédito' : 'créditos'}` : 'Esta acción necesita créditos'}
          {typeof info.balance === 'number' ? ` y te quedan ${Math.max(0, info.balance)}.` : '.'} No se ha cobrado nada.
        </p>
      </div>
      <div className="space-y-2 pt-1">
        {c.packAvailable !== false ? (
          <Button variant="primary" block loading={busy} onClick={buyPack}>
            Comprar {PACK_CREDITS} créditos · {formatPrice('ES', PACK_PRICES.ES)}
          </Button>
        ) : (
          <p className="text-caption text-text-muted">Los packs de {PACK_CREDITS} créditos estarán disponibles muy pronto.</p>
        )}
        <Link href="/precios" onClick={() => setInfo(null)} className="block text-center text-body-sm text-accent-text hover:underline py-1">Cambiar de plan</Link>
        {error && <p role="alert" className="text-caption text-danger-text">{error}</p>}
      </div>
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => setInfo(null)}>Cerrar</Button>
      </div>
    </ModalShell>
  );
}
