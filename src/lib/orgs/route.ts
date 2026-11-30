// Shared bits of the /api/orgs routes. Server-only.

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { requireCaller, type Caller } from '@/lib/data-requests/server';

export type OrgCaller = Caller & { name: string | null };

export async function orgCaller(req: NextRequest): Promise<OrgCaller | NextResponse> {
  const c = await requireCaller(req);
  if (c instanceof NextResponse) return c;
  const u = (await db().collection('users').doc(c.uid).get()).data() ?? {};
  return { ...c, name: (u.name as string | undefined) ?? null };
}

export async function jsonBody(req: NextRequest): Promise<Record<string, unknown>> {
  try { const b = await req.json(); return b && typeof b === 'object' ? b as Record<string, unknown> : {}; } catch { return {}; }
}
