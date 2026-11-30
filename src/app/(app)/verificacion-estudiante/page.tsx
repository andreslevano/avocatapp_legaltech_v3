'use client';

// /verificacion-estudiante — the Estudiante plan is sold only to verified students (D4). A verified
// login email at a university verifies at once; otherwise the request goes to manual review.
import { useEffect, useState } from 'react';
import { GraduationCap } from 'lucide-react';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { useAppAuth } from '@/contexts/AppAuthContext';

type V = { status: 'verified' | 'pending_verification' | 'rejected'; method: string; email: string } | null;
const FIELD = 'w-full bg-bg border border-border-strong rounded-lg px-3 py-2 text-body-sm font-sans text-text focus:border-accent-border';
const LABEL = 'block text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-1';

export default function StudentVerificationPage() {
  const { user } = useAppAuth();
  const [v, setV] = useState<V | undefined>(undefined);
  const [uniEmail, setUniEmail] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const call = async (method: 'GET' | 'POST', body?: object) => {
    const res = await fetch('/api/students/verification', {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({})) as { verification?: V; error?: string };
    if (!res.ok) throw new Error(data.error ?? 'No se pudo completar la verificación.');
    return data.verification ?? null;
  };

  useEffect(() => { call('GET').then(setV).catch(() => setV(null)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (withForm: boolean) => {
    setBusy(withForm ? 'form' : 'login'); setError('');
    try { setV(await call('POST', withForm ? { universityEmail: uniEmail, note } : {})); }
    catch (e) { setError((e as Error).message); }
    setBusy('');
  };

  const checkout = async () => {
    setBusy('pay'); setError('');
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ item: 'estudiante', country: 'ES', interval: 'monthly' }),
      });
      const r = await res.json().catch(() => ({})) as { url?: string; available?: boolean; error?: string };
      if (r.url) { window.location.href = r.url; return; }
      setError(r.available === false ? 'El plan Estudiante estará disponible muy pronto. Te avisaremos.' : r.error ?? 'No se pudo abrir el pago.');
    } catch { setError('No se pudo abrir el pago.'); }
    setBusy('');
  };

  return (
    <div className="flex flex-col h-full">
      <AppHeader title="Verificación de estudiante" />
      <div className="p-4 md:p-6 max-w-xl space-y-5">
        <div className="flex gap-3">
          <div className="shrink-0 w-10 h-10 rounded-full bg-accent-subtle text-accent-text flex items-center justify-center"><GraduationCap size={18} aria-hidden /></div>
          <p className="text-body-sm text-text-muted">
            El plan Estudiante es solo para uso académico: practicas con el tutor y tus documentos llevan la marca «Uso académico». Antes de contratarlo verificamos que estudias Derecho.
          </p>
        </div>

        {v === undefined ? (
          <p className="text-body-sm text-text-muted" aria-live="polite">Cargando…</p>
        ) : v?.status === 'verified' ? (
          <>
            <Alert tone="success" title="Estás verificado">Tu cuenta de estudiante está verificada ({v.email}).</Alert>
            <Button variant="primary" loading={busy === 'pay'} onClick={checkout}>Contratar el plan Estudiante</Button>
          </>
        ) : v?.status === 'pending_verification' ? (
          <Alert tone="info" title="Estamos revisando tu solicitud">Te escribiremos en cuanto la revisemos (normalmente en 1–2 días laborables).</Alert>
        ) : (
          <>
            {v?.status === 'rejected' && (
              <Alert tone="warning" title="No pudimos verificar tu solicitud">Envíanos otra con tu email universitario y una nota (universidad y curso).</Alert>
            )}
            <div className="space-y-2">
              <p className="text-body-sm text-text">Si has entrado con tu email de la universidad, la verificación es inmediata.</p>
              <Button variant="primary" loading={busy === 'login'} onClick={() => submit(false)}>Verificar con mi email de acceso</Button>
            </div>
            <form className="space-y-3 pt-2 border-t border-border" onSubmit={e => { e.preventDefault(); submit(true); }}>
              <p className="pt-3 text-body-sm text-text">¿Entras con otro email? Envíanos tu email universitario y lo revisamos a mano.</p>
              <div><label htmlFor="uni-email" className={LABEL}>Email universitario</label>
                <input id="uni-email" type="email" required className={FIELD} value={uniEmail} onChange={e => setUniEmail(e.target.value)} placeholder="nombre@alumnos.universidad.es" /></div>
              <div><label htmlFor="uni-note" className={LABEL}>Universidad y curso</label>
                <input id="uni-note" className={FIELD} value={note} onChange={e => setNote(e.target.value)} placeholder="Grado en Derecho, 3.º — Universidad…" /></div>
              <Button type="submit" variant="secondary" loading={busy === 'form'}>Enviar solicitud</Button>
            </form>
          </>
        )}
        {error && <p role="alert" className="text-body-sm text-danger-text">{error}</p>}
      </div>
    </div>
  );
}
