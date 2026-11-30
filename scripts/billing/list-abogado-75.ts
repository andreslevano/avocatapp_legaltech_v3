// D5 — Abogado ES: subscriptions still on the legacy 75 €/mes price (IVA incluido) and the proposed move
// to the 69 € price (IVA no incluido) at their next renewal. READ-ONLY: it never changes Stripe. There is
// no --apply on purpose — the move is a price increase for B2C-taxed buyers (75 € with IVA ≈ 61,98 € net;
// 69 € + 21 % IVA = 83,49 €), so it needs prior notice to each customer before anyone runs it.
//
//   npx tsx --env-file=.env.local --tsconfig tsconfig.json scripts/billing/list-abogado-75.ts
//
// Needs STRIPE_SECRET_KEY (read access). Prints subscription ids, status and renewal dates; no emails.

import Stripe from 'stripe';
import { SUBSCRIPTION_PRICE_IDS } from '@/lib/subscription-prices';

(async () => {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) { console.error('STRIPE_SECRET_KEY is not set.'); process.exit(1); }
  const legacy = process.env.STRIPE_PRICE_ABOGADO_ES_LEGACY?.trim() || SUBSCRIPTION_PRICE_IDS.Abogados;
  const target = process.env.STRIPE_PRICE_ABOGADO_ES_M?.trim();
  if (!legacy) { console.error('No legacy Abogado price id (SUBSCRIPTION_PRICE_IDS.Abogados / STRIPE_PRICE_ABOGADO_ES_LEGACY).'); process.exit(1); }
  const stripe = new Stripe(key, { apiVersion: '2023-10-16' });

  const rows: { id: string; status: string; renews: string; cancelAtEnd: boolean }[] = [];
  for (const status of ['active', 'trialing', 'past_due'] as const) {
    for await (const sub of stripe.subscriptions.list({ price: legacy, status, limit: 100 })) {
      rows.push({
        id: sub.id, status: sub.status,
        renews: new Date(sub.current_period_end * 1000).toISOString().slice(0, 10),
        cancelAtEnd: sub.cancel_at_period_end,
      });
    }
  }
  rows.sort((a, b) => a.renews.localeCompare(b.renews));
  console.log(`DRY RUN (read-only) — subscriptions on the legacy Abogado price ${legacy}: ${rows.length}`);
  for (const r of rows) console.log(`  ${r.id}  ${r.status.padEnd(9)} renews ${r.renews}${r.cancelAtEnd ? '  (cancels at period end — skip)' : ''}`);
  console.log('');
  if (!target || target === legacy) {
    console.log('Proposed move: none yet — STRIPE_PRICE_ABOGADO_ES_M still points at the legacy price. Create the 69 € price first.');
  } else {
    console.log(`Proposed move (NOT executed): at each subscription's next renewal, swap the item to ${target}`);
    console.log('  stripe.subscriptions.update(id, { items: [{ id: <item>, price: target }], proration_behavior: "none", billing_cycle_anchor: "unchanged" })');
    console.log('  only after the customer has been notified of the new price (C9 in docs/empresa/PLAN.md).');
  }
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
