'use client';

// The active space (personal or an Empresa) for the app shell. users/{uid}.activeSpace is server-written
// (POST /api/orgs/space); the shell subscribes to it, to the organisation and to the caller's membership,
// and passes the verified result here. A membership that isn't active falls back to the personal space.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from '@/lib/firebase';
import {
  canManage as canManageRole, canWrite as canWriteRole, orgOwnerKey, parseSpace, PERSONAL,
  type Member, type OrgLabels, type OrgScope, type OrgTier, type Space,
} from '@/lib/orgs/core';
import { setSpaceRuntime } from '@/lib/space/client';
import { useOptionalAppAuth } from '@/contexts/AppAuthContext';
import { creditsChanged } from '@/lib/credits/client';

export interface SpaceOrg {
  id: string;
  name: string;
  planTier: OrgTier;
  labels: OrgLabels;
  templates: { nda?: 'mobilityforwork' };
  billing: Record<string, unknown> | null;
  createdAt: unknown;
}

export interface SpaceValue {
  space: Space;
  /** userId / ownerId of this space's data: uid (personal) or org:{orgId}. */
  ownerKey: string;
  uid: string;
  org: SpaceOrg | null;
  member: Pick<Member, 'role' | 'scope' | 'status' | 'monthlyCreditLimit'> | null;
  /** May create and edit in this space (always true in the personal space). */
  canWrite: boolean;
  /** Users and access, credit consumption (owner/admin). */
  canManage: boolean;
  switchTo: (s: Space) => Promise<void>;
  switching: boolean;
}

/** Live org + membership for the requested space. `loading` until both snapshots arrive. */
export function useOrgSpaceState(uid: string | null, activeSpace: unknown) {
  const want = parseSpace(activeSpace);
  const orgId = want.kind === 'org' ? want.orgId : null;
  const [state, setState] = useState<{ key: string | null; org: SpaceOrg | null; member: SpaceValue['member']; orgLoaded: boolean; memberLoaded: boolean }>({ key: null, org: null, member: null, orgLoaded: false, memberLoaded: false });
  useEffect(() => {
    if (!uid || !orgId || !db) { setState({ key: null, org: null, member: null, orgLoaded: true, memberLoaded: true }); return; }
    const key = `${uid}:${orgId}`;
    setState({ key, org: null, member: null, orgLoaded: false, memberLoaded: false });
    const u1 = onSnapshot(doc(db, 'orgs', orgId), s => {
      const d = s.data();
      setState(p => p.key !== key ? p : {
        ...p, orgLoaded: true,
        org: d ? { id: s.id, name: String(d.name ?? ''), planTier: d.planTier, labels: d.labels ?? {}, templates: d.templates ?? {}, billing: d.billing ?? null, createdAt: d.createdAt ?? null } : null,
      });
    }, () => setState(p => p.key !== key ? p : { ...p, org: null, orgLoaded: true }));
    const u2 = onSnapshot(doc(db, 'orgs', orgId, 'members', uid), s => {
      const d = s.data();
      setState(p => p.key !== key ? p : {
        ...p, memberLoaded: true,
        member: d ? { role: d.role, scope: d.scope === 'assigned' ? 'assigned' : 'all', status: d.status, monthlyCreditLimit: d.monthlyCreditLimit ?? null } : null,
      });
    }, () => setState(p => p.key !== key ? p : { ...p, member: null, memberLoaded: true }));
    return () => { u1(); u2(); };
  }, [uid, orgId]);
  const loading = !!orgId && !(state.orgLoaded && state.memberLoaded);
  const active = !!orgId && !!state.org && state.member?.status === 'active';
  return { requested: want, loading, active, org: active ? state.org : null, member: active ? state.member : null };
}

const SpaceContext = createContext<SpaceValue | null>(null);

export function SpaceProvider({ user, org, member, children }: { user: User; org: SpaceOrg | null; member: SpaceValue['member']; children: ReactNode }) {
  const [switching, setSwitching] = useState(false);
  const space: Space = org ? { kind: 'org', orgId: org.id } : PERSONAL;
  const ownerKey = org ? orgOwnerKey(org.id) : user.uid;
  const scope: OrgScope = member?.scope ?? 'all';
  const seesAll = !org || scope === 'all' || member?.role === 'owner' || member?.role === 'admin';

  // Synchronously, so data helpers called during this render see the right space.
  setSpaceRuntime({ uid: user.uid, orgId: org?.id ?? null, scope, seesAll });

  const switchTo = useCallback(async (s: Space) => {
    setSwitching(true);
    try {
      const res = await fetch('/api/orgs/space', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ space: s }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'No se pudo cambiar de espacio.');
      // The shell re-renders from the users/{uid} snapshot; pages reload their data for the new space.
      creditsChanged(); // the balance shown is the new space's (personal or the org pool)
    } finally {
      setSwitching(false);
    }
  }, [user]);

  const value = useMemo<SpaceValue>(() => ({
    space, ownerKey, uid: user.uid, org, member,
    canWrite: !org || canWriteRole(member ? { ...member, status: member.status } : null),
    canManage: !!org && canManageRole(member ? { ...member, status: member.status } : null),
    switchTo, switching,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [ownerKey, user.uid, org, member, switchTo, switching]);

  return <SpaceContext.Provider value={value}>{children}</SpaceContext.Provider>;
}

const noSwitch = async () => { throw new Error('No se puede cambiar de espacio aquí.'); };

/**
 * The active space. Outside the app shell (component harnesses, isolated renders) it is the personal
 * space of the signed-in user — exactly the behaviour before organisations existed.
 */
export function useSpace(): SpaceValue {
  const ctx = useContext(SpaceContext);
  const auth = useOptionalAppAuth();
  if (ctx) return ctx;
  const uid = auth?.user?.uid ?? '';
  return { space: PERSONAL, ownerKey: uid, uid, org: null, member: null, canWrite: true, canManage: false, switchTo: noSwitch, switching: false };
}

/** For components that may render outside the app shell. */
export function useOptionalSpace(): SpaceValue | null {
  return useContext(SpaceContext);
}
