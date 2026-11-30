// An Empresa invite opened while signed out: remembered in this browser so the app brings the person
// back to /empresa/invitacion/{token} after login or sign-up. Only the link token (already in the URL
// they opened); nothing is accepted without their click.

const KEY = 'avocat.pendingInvite';

export function rememberInvite(token: string) {
  try { localStorage.setItem(KEY, JSON.stringify({ token, at: Date.now() })); } catch { /* private mode */ }
}
export function forgetInvite() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}
/** A remembered invite less than a day old (then forgotten). */
export function takePendingInvite(): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    localStorage.removeItem(KEY);
    const v = JSON.parse(raw) as { token?: string; at?: number };
    return typeof v.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v.token) && Date.now() - (v.at ?? 0) < 86_400_000 ? v.token : null;
  } catch { return null; }
}
