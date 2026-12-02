'use client';

import { useEffect, useState, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db } from '@/lib/firebase';
import type { UserDoc } from '@/lib/auth';
import { AppAuthProvider } from '@/contexts/AppAuthContext';
import { SidebarProvider } from '@/contexts/SidebarContext';
import { DocumentsWorkspaceProvider } from '@/contexts/DocumentsWorkspaceContext';
import Rail from '@/components/layout/Rail';
import Sidebar from '@/components/layout/Sidebar';
import SignatureNotifier from '@/components/signatures/SignatureNotifier';
import FocusedSigningHost from '@/components/signatures/FocusedSigningHost';
import YousignSigningHost from '@/components/signatures/YousignSigningHost';
import { ImportJobsProvider } from '@/contexts/ImportJobsContext';
import PreviewVerifyBanner from '@/components/layout/PreviewVerifyBanner';
import { UiThemeProvider, useShellTheme } from '@/contexts/UiThemeContext';
import PaymentGraceBanner from '@/components/billing/PaymentGraceBanner';
import FairUseBanner from '@/components/credits/FairUseBanner';
import OutOfCreditsSheet from '@/components/credits/OutOfCreditsSheet';
import { accessForUserDoc } from '@/lib/billing/access';
import { isPilotUser } from '@/lib/pilot-users';
import { orgAccessFor } from '@/lib/orgs/core';
import { SpaceProvider, useOrgSpaceState } from '@/contexts/SpaceContext';
import OrgBlockedNotice from '@/components/orgs/OrgBlockedNotice';
import OrgJoinBanner from '@/components/orgs/OrgJoinBanner';
import BringWorkBanner from '@/components/orgs/BringWorkBanner';
import { takePendingInvite, takeReturn } from '@/lib/orgs/pending-invite';

const LAWYER_ONLY_PATHS = ['/panel', '/cases'];

function isLawyerOnlyPath(pathname: string) {
  return LAWYER_ONLY_PATHS.some(
    p => pathname === p || pathname.startsWith(p + '/')
  );
}

interface AppShellClientProps {
  children: React.ReactNode;
}

export default function AppShellClient({ children }: AppShellClientProps) {
  const [user,    setUser]    = useState<User | null>(null);
  const [userDoc, setUserDoc] = useState<UserDoc | null>(null);
  const [rawDoc,  setRawDoc]  = useState<(UserDoc & { activeSpace?: unknown }) | null>(null);
  const [fbUser,  setFbUser]  = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const router   = useRouter();
  const pathname = usePathname();
  // Keep a ref so the onSnapshot callback always sees the current pathname
  const pathnameRef = useRef(pathname);
  useEffect(() => { pathnameRef.current = pathname; }, [pathname]);
  // Oscuro · Claro · Automático (src/lib/ui-theme.ts): default dark.
  const theme = useShellTheme(user?.uid ?? null, (userDoc as { uiTheme?: unknown } | null)?.uiTheme);

  useEffect(() => {
    if (!auth) { router.push('/login'); return; }

    let unsubDoc: (() => void) | null = null;

    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      if (!fbUser) { router.push('/login'); return; }
      if (!db)     { setUser(fbUser); setLoading(false); return; }

      if (unsubDoc) unsubDoc();
      unsubDoc = onSnapshot(doc(db, 'users', fbUser.uid), (snap) => {
        if (!snap.exists()) { router.push('/onboarding'); return; }
        const data = snap.data() as UserDoc;
        if (!data.plan || !data.onboardingComplete) { router.push('/onboarding'); return; }
        setFbUser(fbUser);
        setRawDoc(data);
      });
    });

    return () => {
      unsubAuth();
      if (unsubDoc) unsubDoc();
    };
  }, [router]);

  // An Empresa invite opened while signed out: back to it once the person is in the app.
  useEffect(() => {
    if (!rawDoc) return;
    const t = takePendingInvite();
    if (t) { router.push(`/empresa/invitacion/${t}`); return; }
    const back = takeReturn();
    if (back) router.push(back);
  }, [rawDoc, router]);

  // Active space (phase 3): personal, or an Empresa where the membership is active.
  const orgSpace = useOrgSpaceState(fbUser?.uid ?? null, rawDoc?.activeSpace);
  const orgBlocked = !!orgSpace.org && !orgAccessFor(orgSpace.org).allowed;

  useEffect(() => {
    if (!fbUser || !rawDoc || orgSpace.loading) return;
    // In an Empresa space the person works with the organisation's plan (Abogados + tier), whatever
    // their personal plan is; their personal profile, credits and data stay untouched.
    const effective: UserDoc = orgSpace.org
      ? { ...rawDoc, plan: 'Abogados', ...({ planTier: orgSpace.org.planTier } as object) }
      : rawDoc;

    if (!orgSpace.org) {
      // Payment (src/lib/billing/access.ts): a new paid plan that never completed checkout, a
      // cancelled subscription or a failed payment past the 7-day grace goes to /pago. The paid
      // API routes apply the same rule on the server. (An Empresa space follows the org's billing.)
      const access = accessForUserDoc(rawDoc as unknown as Record<string, unknown>, { pilot: isPilotUser(fbUser.email) });
      if (!access.allowed) { router.replace('/pago'); return; }
    }

    // Guard: redirect non-Abogados away from lawyer-only routes.
    // Keep showing spinner (don't call setLoading(false)) until redirect
    // completes so dashboard content never renders for wrong plan.
    if (isLawyerOnlyPath(pathnameRef.current ?? '') && effective.plan !== 'Abogados') {
      router.replace('/agent');
      return;
    }

    setUser(fbUser);
    setUserDoc(effective);
    setLoading(false);
  }, [fbUser, rawDoc, orgSpace.loading, orgSpace.org, router]);

  // Preview by domain needs email_verified in the ID token (src/lib/preview.ts). Firebase only
  // refreshes tokens hourly, so right after verifying the server would still say "No disponible en
  // tu plan": force one refresh when the account is verified but the token isn't.
  useEffect(() => {
    if (!user?.emailVerified) return;
    user.getIdTokenResult()
      .then(r => { if (r.claims.email_verified !== true) return user.getIdToken(true); })
      .catch(() => {});
  }, [user]);

  // Portaled modals render into <body>, outside the shell div, so <body> carries the app theme
  // too while the shell is up (`app-surface` stays as a hook for app-only CSS).
  useEffect(() => {
    document.body.classList.add('app-surface');
    return () => {
      document.body.classList.remove('app-surface');
      delete document.body.dataset.theme;
    };
  }, []);
  useEffect(() => { document.body.dataset.theme = theme.resolved; }, [theme.resolved]);

  if (loading) {
    return (
      <div data-theme={theme.resolved} className="min-h-screen bg-bg flex items-center justify-center">
        <div className="h-8 w-8 rounded-full border-2 border-accent border-t-transparent animate-spin" />
      </div>
    );
  }

  if (!user || !userDoc) return null;

  return (
    <UiThemeProvider value={theme}>
    <AppAuthProvider user={user} userDoc={userDoc}>
    <SpaceProvider user={user} org={orgSpace.org} member={orgSpace.member}>
      <SidebarProvider>
        <DocumentsWorkspaceProvider>
          <ImportJobsProvider>
          <div data-theme={theme.resolved} className="flex h-[100dvh] overflow-hidden bg-bg">
            <Rail user={user} userDoc={userDoc} />
            <Sidebar userDoc={userDoc} />
            <main className="flex-1 overflow-auto flex flex-col min-w-0 pb-16 md:pb-0">
              <PreviewVerifyBanner />
              <PaymentGraceBanner userDoc={userDoc} />
              <FairUseBanner user={user} />
              <OrgJoinBanner />
              {!orgBlocked && <BringWorkBanner />}
              {/* Switching space remounts the page, so it loads the new space's data. */}
              {orgBlocked
                ? <OrgBlockedNotice orgName={orgSpace.org!.name} />
                : <div key={orgSpace.org?.id ?? 'personal'} className="contents">{children}</div>}
            </main>
          </div>
          <SignatureNotifier />
          <FocusedSigningHost />
          <YousignSigningHost />
          <OutOfCreditsSheet user={user} />
          </ImportJobsProvider>
        </DocumentsWorkspaceProvider>
      </SidebarProvider>
    </SpaceProvider>
    </AppAuthProvider>
    </UiThemeProvider>
  );
}
