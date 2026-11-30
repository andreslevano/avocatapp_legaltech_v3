// MOBIFORWORK as an organisation (C14): its NDA / services-contract templates move from "verified
// @mobilityforwork.es email" to "member of the MOBIFORWORK org". DRY RUN BY DEFAULT.
// Existing personal data is NOT moved: members keep their personal space; the org starts empty.
//
//   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/orgs/provision-mobiforwork.ts [--tier EmpresaInicial] [--apply]
//
// Owner: the first named @mobilityforwork.es email in src/lib/preview.ts; the others join as admins.
// Until this runs, the domain rule in src/lib/org-templates keeps working (fallback).

import { FieldValue } from 'firebase-admin/firestore';
import { authAdmin, db } from '@/lib/firebase-admin';
import { PREVIEW_NAMED_EMAILS } from '@/lib/preview';
import { planProvision, provisionOrg } from '@/lib/orgs/server';
import type { OrgTier } from '@/lib/orgs/core';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const apply = process.argv.includes('--apply');

(async () => {
  const existing = await db().collection('orgs').where('templates.nda', '==', 'mobilityforwork').limit(1).get();
  if (!existing.empty) { console.log(`Already provisioned: orgs/${existing.docs[0].id} — nothing to do.`); process.exit(0); }
  const emails = PREVIEW_NAMED_EMAILS.filter(e => e.endsWith('@mobilityforwork.es'));
  const [ownerEmail, ...others] = emails;
  const input = { name: 'MOBIFORWORK', planTier: (arg('--tier') ?? 'EmpresaInicial') as OrgTier, ownerEmail, domains: ['mobilityforwork.es'], country: 'ES', templates: { nda: 'mobilityforwork' as const } };
  const p = apply ? await provisionOrg(input, 'script') : await planProvision(input);
  console.log(apply ? 'APPLIED' : 'DRY RUN (add --apply to write)');
  console.log(`orgs/${p.orgId}: ${p.org.name} · ${p.org.planTier} · domains ${p.org.domains.join(', ')} · templates.nda = mobilityforwork`);
  console.log(`owner: ${p.owner.uid.slice(0, 6)}…`);
  for (const email of others) {
    const u = await authAdmin().getUserByEmail(email).catch(() => null);
    if (!u) { console.log(`skip (no account yet): ${email.replace(/^(.).*@/, '$1…@')}`); continue; }
    console.log(`member admin: ${u.uid.slice(0, 6)}…`);
    if (!apply) continue;
    await db().runTransaction(async tx => {
      tx.set(db().collection('orgs').doc(p.orgId).collection('members').doc(u.uid), {
        role: 'admin', scope: 'all', status: 'active', email: email.toLowerCase(), name: u.displayName ?? null, monthlyCreditLimit: null,
        invitedBy: 'script', via: 'provision', joinedAt: FieldValue.serverTimestamp(), removedAt: null, updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(db().collection('users').doc(u.uid), { orgIds: FieldValue.arrayUnion(p.orgId) }, { merge: true });
    });
  }
  process.exit(0);
})().catch(e => { console.error('Refused:', (e as Error).message); process.exit(1); });
