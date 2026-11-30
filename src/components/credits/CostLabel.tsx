'use client';

// "· 3 créditos" next to an action button. Shown only when the server shows credits.
import { useAppAuth } from '@/contexts/AppAuthContext';
import { costLabel, useCredits } from '@/lib/credits/client';
import type { CreditActionId } from '@/lib/pricing';

export default function CostLabel({ action, suffix = '', className = '' }: { action: CreditActionId; suffix?: string; className?: string }) {
  const { user } = useAppAuth();
  const c = useCredits(user);
  if (!c.visible) return null;
  return <span className={`font-normal opacity-80 ${className}`}> · {costLabel(action)}{suffix}</span>;
}
