// Provision an Empresa organisation by hand (D9: sales-only until EMPRESA_SELF_SERVICE=true).
// DRY RUN BY DEFAULT — prints what it would write. The owner must already have an Avocat account.
// Same logic as POST /api/admin/orgs (src/lib/orgs/server.ts → planProvision / provisionOrg).
//
//   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/orgs/provision-org.ts \
//     --name "Acme Abogados" --tier EmpresaInicial --owner ana@acme.es [--domains acme.es,acme.com] \
//     [--extra-seats 1] [--country ES] [--legal-name "Acme Abogados SLP"] [--tax-id B12345678] \
//     [--monthly-credits 20000  (EmpresaMedida only)] [--interval monthly|annual]
//     [--templates mobilityforwork  (the org's validated NDA / services contract)] [--apply]
//
// MOBIFORWORK with Félix as owner:
//   … --name "MOBIFORWORK" --tier EmpresaInicial --owner felix.dia@mobilityforwork.es \
//     --domains mobilityforwork.es --templates mobilityforwork
//
// Billing is recorded as { status: 'active', source: 'manual' } (invoiced outside Stripe): the org gets
// its monthly plan credits from the next sync. Single Firebase project: this writes to PRODUCTION.

import { planProvision, provisionOrg, type ProvisionInput } from '@/lib/orgs/server';
import type { OrgTier } from '@/lib/orgs/core';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const apply = process.argv.includes('--apply');

(async () => {
  const input: ProvisionInput = {
    name: arg('--name') ?? '', planTier: (arg('--tier') ?? '') as OrgTier, ownerEmail: arg('--owner') ?? '',
    domains: (arg('--domains') ?? '').split(',').map(s => s.trim()).filter(Boolean),
    extraSeats: Number(arg('--extra-seats') ?? 0), country: arg('--country') ?? 'ES',
    legalName: arg('--legal-name') ?? null, taxId: arg('--tax-id') ?? null,
    monthlyCredits: arg('--monthly-credits') ? Number(arg('--monthly-credits')) : null,
    interval: arg('--interval') === 'annual' ? 'annual' : 'monthly',
    ...(arg('--templates') === 'mobilityforwork' ? { templates: { nda: 'mobilityforwork' as const } } : {}),
  };
  if (arg('--templates') && arg('--templates') !== 'mobilityforwork') { console.error('Refused: --templates only accepts "mobilityforwork".'); process.exit(1); }
  try {
    const p = apply ? await provisionOrg(input, 'script') : await planProvision(input);
    console.log(apply ? 'APPLIED' : 'DRY RUN (add --apply to write)');
    console.log(`orgs/${p.orgId}`, JSON.stringify({ ...p.org, billing: { ...p.org.billing, anchor: new Date(p.org.billing.anchor).toISOString() } }, null, 2));
    console.log(`orgs/${p.orgId}/members/${p.owner.uid.slice(0, 6)}…  role owner · scope all · status active`);
    console.log(`users/${p.owner.uid.slice(0, 6)}….orgIds += ${p.orgId}`);
    process.exit(0);
  } catch (e) {
    console.error('Refused:', (e as Error).message);
    process.exit(1);
  }
})();
