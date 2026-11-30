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

/** A remembered invite, without forgetting it (sign-up decides the flow from it). */
export function peekPendingInvite(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { token?: string; at?: number } | null;
    return v && typeof v.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v.token) && Date.now() - (v.at ?? 0) < 86_400_000 ? v.token : null;
  } catch { return null; }
}

// A page to come back to after login (e.g. /empresa/nueva opened from /precios while signed out).
const RETURN_KEY = 'avocat.returnTo';
export function rememberReturn(path: string) {
  try { if (/^\/(empresa\/[a-z]+|compartido)(\?[\w=&-]*)?$/.test(path)) localStorage.setItem(RETURN_KEY, JSON.stringify({ path, at: Date.now() })); } catch { /* ignore */ }
}
export function takeReturn(): string | null {
  try {
    const raw = localStorage.getItem(RETURN_KEY);
    if (!raw) return null;
    localStorage.removeItem(RETURN_KEY);
    const v = JSON.parse(raw) as { path?: string; at?: number };
    return typeof v.path === 'string' && /^\/(empresa\/[a-z]+|compartido)(\?[\w=&-]*)?$/.test(v.path) && Date.now() - (v.at ?? 0) < 86_400_000 ? v.path : null;
  } catch { return null; }
}
