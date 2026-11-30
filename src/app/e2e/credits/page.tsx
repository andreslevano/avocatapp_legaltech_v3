'use client';
// e2e harness: credit UI — balance in the profile panel, cost label, the "sin créditos" sheet and the
// fair-use banner. /api/credits/balance is mocked by the test.
import { useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type { UserDoc } from '@/lib/auth';
import { AppAuthProvider } from '@/contexts/AppAuthContext';
import UserProfilePanel from '@/components/layout/UserProfilePanel';
import CostLabel from '@/components/credits/CostLabel';
import OutOfCreditsSheet from '@/components/credits/OutOfCreditsSheet';
import FairUseBanner from '@/components/credits/FairUseBanner';
import { Button } from '@/components/ui/Button';
import { handleOutOfCredits } from '@/lib/credits/client';
const user = { uid: 'e2e-user', email: 'e2e@example.com', displayName: 'E2E', getIdToken: async () => 'e2e' } as unknown as User;
const userDoc = { uid: 'e2e-user', plan: 'Abogados', displayName: 'E2E', country: 'ES' } as unknown as UserDoc;
export default function Page() {
  const ref = useRef<HTMLButtonElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  if (process.env.NODE_ENV === 'production') return null;
  const generate = async () => {
    await handleOutOfCredits(new Response(JSON.stringify({ code: 'insufficient_credits', balance: 1, cost: 3 }), { status: 402 }));
  };
  return (
    <AppAuthProvider user={user} userDoc={userDoc}>
      <div className="min-h-screen bg-bg" data-theme="dark">
        <FairUseBanner user={user} />
        <div className="p-4 flex flex-wrap gap-3">
          <Button variant="accent" size="md" onClick={generate}>Generar documento<CostLabel action="documento" /></Button>
          <Button variant="secondary" size="md" onClick={() => handleOutOfCredits(new Response(JSON.stringify({ code: 'signature_quota', error: 'Has agotado los envíos a firma de este mes.' }), { status: 402 }))}>Enviar a firma</Button>
          <button ref={ref} aria-label="Perfil" onClick={() => setRect(ref.current!.getBoundingClientRect())}
            className="fixed bottom-4 left-4 w-10 h-10 rounded-full border border-accent-border text-accent-text">A</button>
        </div>
        <UserProfilePanel open={!!rect} onClose={() => setRect(null)} anchorRect={rect} />
        <OutOfCreditsSheet user={user} />
      </div>
    </AppAuthProvider>
  );
}
