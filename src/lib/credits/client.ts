'use client';

// Credits in the browser: idempotency keys, the "sin créditos" sheet and the balance (profile panel,
// cost labels, fair-use banner). The server decides everything (src/lib/credits/server.ts); this only
// shows it. The balance and costs are shown only when the server says so (`visible`: CREDITS_MODE=enforce
// or CREDITS_UI=on) — in shadow mode the app looks exactly as before.

import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { actionCost, type CreditActionId } from '@/lib/pricing';
import type { CreditsView } from './core';

export const newActionKey = () =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

export const creditHeaders = (key: string): Record<string, string> => ({ 'Idempotency-Key': key });

const OUT_EVENT = 'avocat:out-of-credits';
const CHANGED_EVENT = 'avocat:credits-changed';

export interface OutOfCredits { balance: number | null; cost: number | null; message?: string; kind?: 'credits' | 'signatures' }

/** Opens the "sin créditos" sheet (mounted once in AppShellClient). */
export function showOutOfCredits(info: OutOfCredits) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<OutOfCredits>(OUT_EVENT, { detail: info }));
}
export function onOutOfCredits(fn: (i: OutOfCredits) => void) {
  const h = (e: Event) => fn((e as CustomEvent<OutOfCredits>).detail);
  window.addEventListener(OUT_EVENT, h);
  return () => window.removeEventListener(OUT_EVENT, h);
}

/** Call after any charged action so the balance refreshes. */
export function creditsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED_EVENT));
}

/**
 * If a response is "sin créditos" (402 insufficient_credits — not the payment gate's 402), opens the
 * sheet and returns true. Reads a clone, so the caller can still read the body.
 */
export async function handleOutOfCredits(res: Response): Promise<boolean> {
  if (res.status !== 402) { if (res.ok) creditsChanged(); return false; }
  const body = await res.clone().json().catch(() => ({})) as { code?: string; balance?: number; cost?: number; error?: string };
  if (body.code === 'signature_quota') { showOutOfCredits({ kind: 'signatures', balance: null, cost: null, message: body.error }); return true; }
  if (body.code !== 'insufficient_credits') return false;
  showOutOfCredits({ kind: 'credits', balance: body.balance ?? null, cost: body.cost ?? null, message: body.error });
  return true;
}

/** Browser-generated documents (MOBIFORWORK NDA, services contract): charge before rendering. */
export async function consumeInBrowser(user: User, action: 'documento' | 'consulta-documento', key: string, meta: { tool: string; docId?: string } ): Promise<boolean> {
  try {
    const res = await fetch('/api/credits/consume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}`, ...creditHeaders(key) },
      body: JSON.stringify({ action, ...meta }),
    });
    if (await handleOutOfCredits(res)) return false;
    return true;
  } catch {
    return true; // network error: never block (the server would have failed open too)
  }
}

export interface CreditsState extends Partial<CreditsView> {
  visible: boolean;
  mode?: 'off' | 'shadow' | 'enforce';
  packAvailable?: boolean;
  signaturePackAvailable?: boolean;
  country?: string;
  /** Firma Avocat sends this period (D3). */
  signatures?: { allowance: number | null; used: number; packs: number };
  loading: boolean;
}

let cache: { uid: string; at: number; data: CreditsState } | null = null;
let inflight: Promise<CreditsState> | null = null;

async function fetchCredits(user: User): Promise<CreditsState> {
  if (cache && cache.uid === user.uid && Date.now() - cache.at < 30_000) return cache.data;
  inflight ??= (async () => {
    try {
      const res = await fetch('/api/credits/balance', { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const data = res.ok ? { ...(await res.json()), loading: false } as CreditsState : { visible: false, loading: false };
      cache = { uid: user.uid, at: Date.now(), data };
      return data;
    } catch {
      return { visible: false, loading: false };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Balance + whether to show credits at all. Refreshes after creditsChanged(). */
export function useCredits(user: User | null | undefined): CreditsState {
  const [state, setState] = useState<CreditsState>(() => (cache && user && cache.uid === user.uid ? cache.data : { visible: false, loading: true }));
  useEffect(() => {
    if (!user) return;
    let alive = true;
    const load = () => fetchCredits(user).then(d => { if (alive) setState(d); });
    load();
    const onChange = () => { cache = null; load(); };
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => { alive = false; window.removeEventListener(CHANGED_EVENT, onChange); };
  }, [user]);
  return state;
}

/** "3 créditos" / "1 crédito". */
export function creditsLabel(n: number): string {
  return `${n.toLocaleString('es-ES')} ${n === 1 ? 'crédito' : 'créditos'}`;
}
export const costLabel = (action: CreditActionId) => creditsLabel(actionCost(action));
