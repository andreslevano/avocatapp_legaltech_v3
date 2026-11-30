'use client';

// Shown instead of the page when the active Empresa's subscription isn't active (the org's billing
// decides, not the member's). The person can always go back to their personal space.

import { Building2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useSpace } from '@/contexts/SpaceContext';
import { PERSONAL } from '@/lib/orgs/core';

export default function OrgBlockedNotice({ orgName }: { orgName: string }) {
  const { switchTo, canManage } = useSpace();
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div className="max-w-md text-center space-y-4">
        <Building2 size={32} className="mx-auto text-text-muted" aria-hidden />
        <h1 className="text-h3 text-text-heading">La suscripción de {orgName} no está activa</h1>
        <p className="text-body-sm text-text-muted">
          {canManage
            ? 'Revisa el pago de la empresa o habla con ventas para reactivarla. Tu espacio personal sigue disponible.'
            : 'Avisa a un administrador de la empresa. Mientras tanto, puedes seguir en tu espacio personal.'}
        </p>
        <Button loading={busy} onClick={async () => { setBusy(true); try { await switchTo(PERSONAL); } finally { setBusy(false); } }}>
          Ir a mi espacio personal
        </Button>
      </div>
    </div>
  );
}
