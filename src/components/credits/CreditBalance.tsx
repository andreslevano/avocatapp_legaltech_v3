'use client';

// Profile panel: balance and this month's usage. Hidden unless the server shows credits
// (CREDITS_MODE=enforce or CREDITS_UI=on), so shadow mode changes nothing on screen.
import Link from 'next/link';
import type { User } from 'firebase/auth';
import { Coins } from 'lucide-react';
import { creditsLabel, useCredits } from '@/lib/credits/client';

const fmtDate = (ms: number) => new Date(ms).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });

export default function CreditBalance({ user }: { user: User }) {
  const c = useCredits(user);
  if (!c.visible || c.balance === undefined) return null;
  const monthly = c.monthly ?? null;
  const used = c.used ?? 0;
  const pct = monthly ? Math.min(100, Math.round((used / monthly) * 100)) : null;
  return (
    <div className="px-4 py-3 border-b border-border" data-testid="credit-balance">
      <div className="flex items-center justify-between">
        <span className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted">Créditos</span>
        <Link href="/precios#creditos" className="text-caption text-accent-text hover:underline">Comprar créditos</Link>
      </div>
      <p className="mt-1.5 flex items-center gap-2 text-body-sm text-text">
        <Coins size={16} aria-hidden className="text-text-muted" />
        <span><strong className="font-semibold text-text-heading">{c.balance.toLocaleString('es-ES')}</strong> disponibles</span>
      </p>
      {monthly !== null && pct !== null && (
        <div className="mt-2">
          <div className="h-1.5 rounded-full bg-surface-muted overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={monthly} aria-valuenow={Math.min(used, monthly)} aria-label="Uso del mes">
            <div className={`h-full ${c.warn ? 'bg-warning-text' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-caption text-text-muted">
            Este mes: {creditsLabel(used)} de {monthly.toLocaleString('es-ES')}
            {c.periodEnd ? ` · se renuevan el ${fmtDate(c.periodEnd)}` : ''}
          </p>
        </div>
      )}
      {c.signatures && c.signatures.allowance !== null && (
        <p className="mt-1 text-caption text-text-muted">
          Envíos a firma este mes: {Math.min(c.signatures.used, c.signatures.allowance)} de {c.signatures.allowance}
          {c.signatures.packs > 0 ? ` · ${c.signatures.packs} de packs` : ''}
        </p>
      )}
      {c.nextExpiry && (
        <p className="mt-1 text-caption text-text-muted">{creditsLabel(c.nextExpiry.amount)} de packs o bienvenida caducan el {fmtDate(c.nextExpiry.at)}</p>
      )}
    </div>
  );
}
