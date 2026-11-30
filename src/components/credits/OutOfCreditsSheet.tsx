'use client';

// "Sin créditos" — opened by handleOutOfCredits() whenever a charged action is refused (enforce mode).
// Offers the 30-credit pack (when its Stripe price exists) and the plans page. Mounted once in the shell.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { User } from 'firebase/auth';
import { Coins, PenLine } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ModalShell } from '@/components/documents/modals';
import { onOutOfCredits, useCredits, type OutOfCredits } from '@/lib/credits/client';
import { PACK_CREDITS, PACK_PRICES, SIGNATURE, formatPrice, isCountryCode, type CountryCode } from '@/lib/pricing';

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
  const signatures = info.kind === 'signatures';
  const country: CountryCode = c.country && isCountryCode(c.country) ? c.country : 'ES';
  const sigPrice = SIGNATURE.pack.prices[country];
  const available = signatures ? c.signaturePackAvailable === true && sigPrice !== undefined : c.packAvailable !== false;

  const buyPack = async () => {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ item: signatures ? 'firmas5' : 'pack30', country, interval: 'monthly' }),
      });
      const r = await res.json().catch(() => ({})) as { url?: string };
      if (r.url) { window.location.href = r.url; return; }
      setError(signatures ? 'Los packs de envíos estarán disponibles muy pronto.' : 'Los packs de créditos estarán disponibles muy pronto.');
    } catch { setError('No se pudo abrir el pago. Inténtalo de nuevo.'); }
    setBusy(false);
  };

  return (
    <ModalShell title={signatures ? 'Has agotado tus envíos a firma' : 'Te has quedado sin créditos'} onClose={() => setInfo(null)} sheetOnMobile>
      <div className="flex gap-3">
        <div className="shrink-0 w-10 h-10 rounded-full bg-accent-subtle text-accent-text flex items-center justify-center">{signatures ? <PenLine size={18} aria-hidden /> : <Coins size={18} aria-hidden />}</div>
        {signatures ? (
          <p className="text-body-sm text-text-muted">
            Ya has usado los envíos a firma incluidos este mes. Un pack de {SIGNATURE.pack.sends} envíos te sirve durante 12 meses y no gasta créditos. No se ha enviado nada.
          </p>
        ) : (
          <p className="text-body-sm text-text-muted">
            {info.cost ? `Esta acción necesita ${info.cost} ${info.cost === 1 ? 'crédito' : 'créditos'}` : 'Esta acción necesita créditos'}
            {typeof info.balance === 'number' ? ` y te quedan ${Math.max(0, info.balance)}.` : '.'} No se ha cobrado nada.
          </p>
        )}
      </div>
      <div className="space-y-2 pt-1">
        {available ? (
          <Button variant="primary" block loading={busy} onClick={buyPack}>
            {signatures
              ? `Comprar ${SIGNATURE.pack.sends} envíos · ${formatPrice(country, sigPrice!)}`
              : `Comprar ${PACK_CREDITS} créditos · ${formatPrice(country, PACK_PRICES[country])}`}
          </Button>
        ) : (
          <p className="text-caption text-text-muted">{signatures ? `Los packs de ${SIGNATURE.pack.sends} envíos` : `Los packs de ${PACK_CREDITS} créditos`} estarán disponibles muy pronto.</p>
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
