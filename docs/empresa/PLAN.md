# Empresa + Precios v4 — phase 0 audit and plan

**Branch:** `feat/empresa-p0-audit` (from `dev` @ `4085562a`) · **Date:** 27 Nov 2026 · **No product code in this phase.**
Scope reference: `docs/empresa/EMPRESA_SCOPE.md` (partner deck). Pricing source of truth: `src/lib/pricing.ts` + `docs/pricing/PRECIOS_V4_REPORT.md` — **v4 wins** over the deck; the epic's D1–D10 win over v4 where they change it.

Contents: 1 Current state · 2 Billable entry points · 3 Legacy paid flows · 4 Target data model (credits) · 5 Target data model (organisations) · 6 Collections that need `orgId` · 7 Rules · 8 Migrations · 9 Env vars and Stripe prices · 10 Conflicts and decisions to confirm · 11 Risks · 12 Per-phase file list · 13 Verification baseline

---

## 1. Current state (on `dev`)

### Plans and catalogue
- `src/lib/pricing.ts` (v4): 6 plans, 5 countries, `WELCOME_CREDITS = 20`, `PACK_CREDITS = 30`, `TRIAL_DAYS = 14`, `CREDIT_COSTS` (consulta 1 · documento 3 · análisis 5 · investigación 5 soon · firma-cupo 0 · **firma-extra 20** · firma-docusign 0), `SIGNATURE.monthlySends` (particular 1 · abogado 5 · inicial 20 · negocio 60), `externalsIncluded` 25 / 250 / unlimited, Estudiante **120** credits/month.
- `PRICES.ES.abogado = ABOGADO_ES_LEGACY` = **75 € IVA incluido, monthly only** (temporary; catalogue target is 69 € IVA no incluido).
- `src/lib/plans.ts`: legacy exports derived from pricing.ts; stored plans stay `Abogados | Autoservicio | Estudiantes`; Empresa = `plan: 'Abogados'` + `planTier`.
- Members: `members: 3 / 10 / null`; no seat add-on, no seat maximum.

### Checkout and billing
- `POST /api/checkout` (`src/lib/checkout.ts`): ID token → env price id (`STRIPE_PRICE_<PLAN>_<CC>_<M|Y>`, `STRIPE_PRICE_PACK30_<CC>`) → Stripe session; metadata `{userId, kind, planId, planType, planTier, country, interval, credits}`; Abogado trial 14 d; subscriptions return to `/pago`. `a Medida` is never sellable. Only `STRIPE_PRICE_ABOGADO_ES_M` exists today (points at the 75 € legacy price).
- `src/lib/billing/access.ts` + `server.ts`: per-**user** access (`users.billing.status`, 7-day grace, enforcement from 26 Nov 2026), `paymentGate`, `requirePaidCaller`.
- `functions/src/billing-status.ts`: webhook → `users.billing` (subscription status). Hooked first in `processWebhookAsync`.
- Legacy Cloud Functions still deployed: `createCheckoutSession` (per-document purchases, see §3), `createBillingPortalSession` (accepts any `userId` — to delete), `stripeWebhook` (legacy grants: Autoservicio **+100 credits per cycle**, `credito_topup`, per-document generation after payment).

### Credits
- Storage: `users/{uid}.creditos_disponibles` / `creditos_consumidos` (server-only fields) + `users/{uid}/creditos_log/{id}` (owner-read, server-write).
- `POST /api/creditos/consumir`: **only `plan === 'Autoservicio'` is charged, always 1 credit**; everybody else returns `remaining: -1` (unlimited). Called from the browser **after** the work (`src/lib/creditos.ts` → `consumirCredito`) by 3 pages only: `tools/extraccion-datos`, `tools/analisis`, `tools/generacion`. No idempotency key; no refund.
- `POST /api/creditos/bienvenida`: 20 welcome credits once (`welcomeCreditsGranted`), server-side, called by signup.
- `functions/src/credit-grants.ts` (on `dev`): the v4 grant table only (`V4_MONTHLY_CREDITS`, `subscriptionGrant` — **annual = 12 months at once**, `packGrant`). **Not wired**: the B9 webhook commit `916eefd9` lives only on `feat/precios-v4`.
- B9 on `feat/precios-v4` is **based on an older `dev`**: merging it as-is would remove `applyBillingEvent` (billing status) and the `processSignatureEvent` export. → Re-implement its logic on current `dev` in phase 2; never merge the branch.

### Signatures
- `src/lib/signatures/server.ts` `startSignatureRequest(uid, …)`: ownership by `documents.userId`; provider via `chooseProvider` (Yousign default, DocuSign when requested + enabled). **No allowance / quota check anywhere.** `SIGNATURE_PROVIDER_LIVE` off.

### Organisations
- None. Everything is keyed by `userId` (or `ownerId` for `data_requests`, `negotiations`). `Negotiation.orgId` exists, always `null`.
- `src/lib/org-templates/index.ts` `orgNdaTemplateFor(identity)`: MOBIFORWORK by **verified email domain `mobilityforwork.es`** or a named list. Used by: `tools/nda`, `tools/contrato-servicios`, `tools/generacion`, `tools/page`, `negociaciones/nueva`, `api/org-templates/[id]`, `api/agent-v2`, `lib/negotiations/server.ts` (gate: only MFW can negotiate), `lib/data-requests/catalog.ts`, `lib/branding.ts`. Templates stored at `org_templates/mobilityforwork.es…` (Firestore + Storage).

---

## 2. Every billable entry point and where to charge it

"Charge" = server-side `consume()` **before** the expensive call, `refund()` on failure (phase 1). Idempotency key = client-generated UUID sent in `Idempotency-Key` header (fallback: route-specific key, below).

| # | Entry point | Called from | AI / cost | Auth today | D8 action → credits | Where to charge |
|---|---|---|---|---|---|---|
| 1 | `POST /api/agent-v2` (Cloud Run direct) | `AgentChat.tsx` (`/agent`), `AgentV2Chat.tsx` (`/agent-v2`) | Claude Sonnet + tools (RAG, normativa) + GPT-4o fallback; PDF/DOCX/XLSX extraction | ID token + `paymentGate` | **consulta 1**; if the answer is a legal document that `isLegalDocument()` auto-saves → **+2 top-up** to reach documento 3 (see C4) | route, after auth, before the Anthropic call; refund if no text was produced |
| 2 | `POST /api/agent` | `tools/generacion` (escritos), `tools/extraccion-datos` | GPT-4o, 4000 tokens | `requirePaidCaller` | generacion → **documento 3**; extracción → **análisis 5** (D8 "OCR / data extraction per the analysis rule") | route; client passes `action: 'documento' \| 'extraccion'` (server validates against an allow-list; tool name stored in meta). Remove the post-hoc `consumirCredito` calls |
| 3 | `POST /api/tools/analisis` | `tools/analisis` | GPT-4o, 2000 tokens | `requirePaidCaller` | **análisis 5** | route |
| 4 | `POST /api/tools/nda` (SSE) | `tools/nda` (generic NDA) | Claude Sonnet, 3000 tokens | `requirePaidCaller` | **documento 3** | route, before the stream starts; refund on stream error before `done` |
| 5 | MOBIFORWORK NDA (`renderMfwNda`) — template and "Borrador para negociar" | `tools/nda` `handleGenerateFromTemplate` / `handleGenerateDraft` (browser) | none (deterministic) | — | **documento 3** (D8: NDA draft = generated document) | browser → `POST /api/credits/consume {action:'documento', key}` before render |
| 6 | Contrato de servicios MOBIFORWORK | `tools/contrato-servicios` `generate()` (browser) | none | — | **documento 3** | same as #5 |
| 7 | `POST /api/cases/intake` | `cases/new` | GPT-4o, 1500 tokens (case from documents) | `requirePaidCaller` | **análisis 5** (extraction rule) | route |
| 8 | `POST /api/contracts/extract` | "Analizar como contrato" (documents, case) | LLM structured extraction (`lib/contracts/server.ts`) | ID token | **análisis 5** | route |
| 9 | `POST /api/legal/check` | `/legal-changes` "Revisar cambios legales" (1 request per NDA) | LLM (`lib/legal/check-server.ts`) | ID token | **análisis 5** per NDA — not in D8 (see C5) | route |
| 10 | `POST /api/email/assist/search` | `EmailAssistant` | Haiku plan + rank | `requireEmailCaller` (+ payment) | **consulta 1** — not in D8 (C5) | route |
| 11 | `POST /api/email/assist/digest` (Cloud Run) | `EmailAssistant` | Sonnet 8k + attachment extraction | `requireEmailCaller` | **análisis 5** per run (≤ 25 emails) — C5 | route; refund on `stepError` |
| 12 | `POST /api/email/assist/reply` | `EmailAssistant` | Sonnet | `requireEmailCaller` | **documento 3** — C5 | route |
| 13 | `POST /api/gmail/analyze` | `tools/revision-email` single-email | Haiku 1200 | `requirePaidCaller` | **análisis 5** — C5 | route |
| 14 | `POST /api/reclamacion-cantidades` | `ReclamacionProcessSimple` (`escritos/reclamacion-cantidad`) | OpenAI (`lib/openai-reclamacion.ts`) | **NONE — trusts `uid` from the body** (C2) | **documento 3** | route, after adding `requirePaidCaller` |
| 15 | Estudiantes generation (`tools/estudiantes` → Stripe → webhook `generateStudentDocumentPackage`) | legacy per-document payment (§3) | GPT-4o in the Cloud Function | Stripe | **documento 3** (after D4 migration) | phase 2: replace the per-document Stripe flow with a credit charge |
| 16 | Acción de tutela / reclamación via Cloud Functions (`createCheckoutSession` → webhook) | `TutelaProcessSimple`, `ReclamacionProcessSimple` | GPT-4o in the webhook | Stripe | documento 3 (if migrated) | phase 2 decision (C1) |
| 17 | `POST /api/documents/embed`, `embed-all` | after every save | Vertex embeddings (cheap) | ID token | **0** (infrastructure) | none |
| 18 | `POST /api/data-requests` (+ public token) | client data requests | none | ID token | **0** (D8) | none |
| 19 | `POST /api/negotiations` + respond / finalize / final-document | negotiation rounds | none | ID token / token | **0** (D8; the draft was charged in #5) | none |
| 20 | `POST /api/signatures` (`startSignatureRequest`) | `SignAndSendButton` | Yousign / DocuSign API cost | ID token | **0 credits**; consumes **1 send of the monthly allowance**, then a **signature pack** (D3); own DocuSign → free, outside allowance | `startSignatureRequest`, before the provider call (phase 2) |
| 21 | `POST /api/signatures/manual*` | manual signing | none | ID token | 0, no allowance | none |
| 22 | Microsoft import jobs | integrations | none (Graph copy) | ID token | 0 | none |
| 23 | `/api/admin/*`, `/api/cron/contract-alerts` | admin / scheduler | LLM in legal-changes runs | admin / cron secret | not charged (platform cost) | none |
| 24 | Investigación profunda | not built | — | — | 5 (soon) | when built |

Dead/legacy callers found (no route on `dev`): `/api/accion-tutela`, `/api/accion-tutela/ocr`, `/api/analisis-exito`, `/api/analyze-documents`, `/api/analyze-pdf` (called from `TutelaProcessSimple` and `escritos/accion-tutela/historial`). `getExtraccionDatosExtractEndpoint` is no longer used. Not charged; listed for cleanup.

---

## 3. Legacy paid flows outside the credit model

| Flow | Today | Users affected | Proposal |
|---|---|---|---|
| Autoservicio legacy subscription (50 €/mes) | webhook +100 credits/cycle | existing subscribers | Keep; phase 1 migration maps it to a `plan` bucket of 100/month (D1 rollover applies) |
| `credito_topup` 10 € (`tools/page.tsx`) | Cloud Function checkout, +N credits | Autoservicio | Replace with Pack 30 (`/api/checkout`) when `STRIPE_PRICE_PACK30_ES` exists; keep the webhook branch for in-flight payments |
| Estudiantes 3 €/escrito (`tools/estudiantes`, `generateStudentDocumentPackage`) | Stripe one-off → webhook generates the document | Estudiantes | Phase 2 (D4): 60-credit subscription + credit charge; legacy flow behind a flag until then |
| Reclamación / tutela per-document (`createCheckoutSession`, `documentType`) | Stripe one-off → webhook generates | Particulares (ES) / CO (tutela, COP) | **Decision C1** |

---

## 4. Target data model — credits (phase 1)

```ts
// Subject: who owns the balance.
type Subject = { kind: 'user'; uid: string } | { kind: 'org'; orgId: string; memberUid: string };
// subjectId = `u_${uid}` | `o_${orgId}`  (memberUid is recorded on the ledger, not part of the id)

// credit_accounts/{subjectId}  — server-only writes; owner (or org admin) reads
{ subject, balance,            // cache = Σ remaining of live buckets (+ negative overage, see fair use)
  monthly: number | null,      // plan allowance (for 80 % warning, rollover cap 2×, overage 20 %)
  fairUse: boolean,
  period: { start, end },      // current plan month (anniversary)
  usedThisPeriod: number,
  overageThisPeriod: number,
  signatures: { allowance, usedThisPeriod, period },   // D3 (phase 2)
  updatedAt }

// credit_accounts/{subjectId}/buckets/{bucketId}
{ source: 'plan' | 'rollover' | 'welcome' | 'pack' | 'grant',
  amount, remaining, grantedAt, expiresAt | null, grantKey }   // grantKey = Stripe event / invoice id (idempotent grants)

// credit_ledger/{ledgerId}   ledgerId = sha256(subjectId + ':' + idempotencyKey)  → same key never charges twice
{ subjectId, subject, actorUid, space: 'personal' | orgId,
  action: CreditActionId, delta,               // negative = consume, positive = grant / refund
  breakdown: [{ bucketId, source, amount }],
  enforced: boolean,                           // false in shadow mode
  mode: 'shadow' | 'enforce',
  status: 'charged' | 'refunded' | 'shadow',
  refundOf?: ledgerId, reason?, meta: { route, tool, docId?, caseId? },
  createdAt }
```

- **Spend order (D1):** current-month `plan` → `rollover` → `welcome` → `pack` (oldest `grantedAt` first within each source; expired buckets skipped). `grant` (manual/admin) is spent with `welcome`.
- **Fair use (D7, Abogado):** warn when `usedThisPeriod ≥ 80 % × monthly`; when all buckets are empty, allow **overage up to 20 % × monthly** (recorded as `overageThisPeriod`, balance may go to −120); beyond that → `InsufficientCredits` with "Comprar créditos / Cambiar de plan". Next grant first repays overage. (Order vs packs: C3.)
- **Never block mid-action:** one charge per action, taken before work starts. Agent document top-up (+2) is best-effort and never fails the request (C4).
- **Modes:** `CREDITS_MODE=off | shadow | enforce` (default `shadow`). Shadow: compute the breakdown, write the ledger with `enforced:false, status:'shadow'`, **do not touch buckets**, never block. Enforce: transaction updates buckets + account + ledger.
- **Refund:** `refund(ledgerId, reason)` — idempotent (`refund_${ledgerId}`), returns credits to the same buckets (if expired → a `grant` bucket expiring in 30 days).
- **Reads:** keep `users.creditos_disponibles` mirrored from `credit_accounts.balance` during transition so existing UI (`settings/suscripcion`, `tools/page`) keeps working; remove later.
- **Indexes:** `credit_ledger`: `subjectId ASC + createdAt DESC`; `subjectId + action + createdAt` (admin report); `actorUid + createdAt` (org member usage).

---

## 5. Target data model — organisations (phase 3–4)

```ts
// orgs/{orgId}
{ name, legalName, taxId, country, planTier: 'EmpresaInicial'|'EmpresaNegocio'|'EmpresaMedida',
  seatsIncluded, extraSeats, seatsMax, externalsLimit: number | null, signatureAllowance,
  domains: string[],                // verified domains for proposals (never public domains)
  ownerUid, labels: { clients?, partners?, providers? },
  billing: BillingRecord, stripe_customer_id?, templates?: { nda?: 'mobilityforwork' },
  createdAt }

// orgs/{orgId}/members/{uid}
{ role: 'owner'|'admin'|'editor'|'viewer', scope: 'all'|'assigned',
  status: 'invited'|'active'|'removed', email, monthlyCreditLimit?: number,
  invitedBy, joinedAt, removedAt? }

// org_invites/{tokenHash}   (hashToken/newToken from src/lib/data-requests/token.ts)
{ orgId, email, role, scope, invitedBy, expiresAt, acceptedAt?, revokedAt? }

// org_proposals/{orgId_uid}   domain match → admin approves (never automatic)
{ orgId, uid, email, status: 'pending'|'approved'|'dismissed', createdAt }

// users/{uid}
activeSpace: { kind: 'personal' } | { kind: 'org', orgId }
orgIds: string[]                    // server-maintained mirror of active memberships (fast switcher)

// orgs/{orgId}/externals/{id}   (phase 4)
{ relationship: 'client'|'partner'|'provider', role: 'viewer'|'signer', email, uid?, clientId?, status }
```

- Org billing reuses `src/lib/billing/access.ts` with the org's `billing`; member access = membership active **and** org access allowed.
- A user can be in several orgs (D10); one active space at a time.
- Leaving: membership `removed`; personal space untouched; org data stays (`orgId` set).

---

## 6. Collections (and Storage paths) that need `orgId`

`orgId` optional; **absent/null = personal**. Backfill: none (existing data stays personal).

| Collection | Owner field today | Needs | Notes |
|---|---|---|---|
| `documents` | `userId` | `orgId`, `assignees[]` (denormalised from the case), `sharedWith[]` (phase 4) | vector search (`findNearest` in agent-v2) needs a filter on `orgId` → new vector index |
| `folders` | `userId` | `orgId` | rule checks parent folder same space |
| `cases` | `userId` | `orgId`, `assignees[]` | scope `assigned` |
| `clients` | `userId` | `orgId` | |
| `conversations` + `users/{uid}/conversations` | `userId` | `orgId` on the top-level collection | org chats stay with the org; the `users/{uid}` sub-collection stays personal |
| `contracts` (+ `contract_alerts`) | `userId` | `orgId`, `assignees[]` | alert digests per org admin |
| `signature_requests` | `userId` | `orgId`, `sharedWith[]` | allowance from the org account |
| `data_requests` | `ownerId` | `orgId` | |
| `negotiations` (+ sub-collections) | `ownerId` | `orgId` (field exists) | MFW gate → org template |
| `notifications` | `userId` | `orgId` | bell filtered by active space |
| `nda_checks`, `legal_seen` | `userId` | `orgId` | legal-change checks per org |
| `import_jobs` | `userId` | `orgId` | Microsoft import into the org space |
| `uploaded_files`, `document_uploads` | `userId` | `orgId` | |
| `credit_ledger` | — | `subjectId` / `space` | new |
| Personal only (no `orgId`) | | | `users/*` sub-collections (`extraccion_datos_*`, `reclamaciones_cantidades`, `creditos_log`), `purchases`, `payment_metadata`, `integration_secrets` (per user; org integrations out of scope) |

**Storage:** new tree `orgs/{orgId}/{section}/…` (`casos/{caseId}`, `generacion-escritos`, `branding`). `storage.rules` uses `firestore.get(/orgs/{orgId}/members/{uid})` for membership. `src/lib/storage-paths.ts` gains a space-aware helper. Personal paths unchanged.

**Code that resolves the space:** every client query helper in `src/lib/firestore.ts`, `storage-client.ts`, `folders/*`, `contracts/*`, `signatures/client.ts`, `negotiations/client.ts`, `data-requests/client.ts`, and server routes that query by `userId` (agent-v2 tools, email `relatedInAvocat`, legal, contracts, cron). Proposed: one `SpaceContext` (client) + `resolveSpace(caller)` (server) returning `{ kind, orgId?, uid, role, scope }` and query helpers `whereSpace(q, space)`.

---

## 7. Rules changes

Phase 1:
- `credit_accounts/{sid}`: read if `sid == 'u_' + auth.uid` (org: phase 3 admin); no client writes. `buckets` sub-collection: same read; no writes.
- `credit_ledger/{id}`: read if `resource.data.subjectId == 'u_' + auth.uid`; no client writes.
- `users/{uid}`: add `creditAccount`-mirror fields and `studentVerification` to the server-only denylist (create + update).

Phase 3 (helpers): `isMember(orgId)`, `role(orgId)`, `canWrite(orgId)` (owner/admin/editor), `inScope(orgId, assignees)`.
- Each owner rule becomes `personal(resource) || orgRead(resource)`; creates require `orgId == activeSpace` membership with a write role; `orgId` immutable.
- `assigned` scope: list queries must include `where('assignees','array-contains',uid)`; rules check `resource.data.assignees.hasAny([auth.uid])`.
- `orgs/{orgId}`: read by members; writes server-only. `members`: read by members (admins see all; others see self); writes server-only. `org_invites`, `org_proposals`: server-only.
- `users.activeSpace`: client-writable only to `personal` or an org where `exists(members/{uid})` with `status == 'active'`.
- Externals never match org rules (phase 4 reads go through server routes / tokens, or a dedicated `sharedWith` rule).
- Cost: each org rule evaluation does 1–2 `get()`s; acceptable, but list queries over many docs are fine (rules evaluate per query, not per doc).

---

## 8. Migrations (all `--dry-run` by default; never run without your OK)

| Phase | Script | Does | Dry-run output |
|---|---|---|---|
| 1 | `scripts/credits/migrate-legacy-balances.ts` | `users.creditos_disponibles > 0` → `credit_accounts/u_{uid}` + bucket (`welcome` if `welcomeCreditsGranted` and ≤ 20, else `grant`; expiry 12 months from migration); legacy Autoservicio subscribers → `monthly: 100` plan account | count by plan, total credits, sample uids (no emails printed) |
| 2 | `scripts/billing/list-abogado-75.ts` | Stripe read-only: subscriptions on the 75 € price; proposed switch at next renewal (`proration_behavior: none`, `billing_cycle_anchor` unchanged) | table: subscription id, status, next renewal, proposed price env |
| 2 | `scripts/credits/backfill-annual-schedule.ts` | annual subscribers (none expected yet) → `period` anchors | list |
| 3 | `scripts/orgs/provision-org.ts` (+ admin route `POST /api/admin/orgs`) | create org, owner, domains, plan tier, seats (manual sales, D9) | the docs it would write |
| 3 | `scripts/orgs/provision-mobiforwork.ts` | MOBIFORWORK org from today's named emails/domain so templates keep working through membership | memberships it would create; **existing personal data is not moved** |
| 3 | (indexes) | `firestore.indexes.json`: `orgId + createdAt` per collection, `orgId + assignees` (array) + `createdAt`, vector index on `documents (orgId, embedding)` | deploy with `firebase deploy --only firestore:indexes` (your OK) |

Admin SDK scripts against production were blocked by the auto-mode classifier before; I'll give you the command to run with `!`.

---

## 9. Env vars and Stripe prices

| Name | Phase | Default | Meaning |
|---|---|---|---|
| `CREDITS_MODE` | 1 | `shadow` | `off \| shadow \| enforce` |
| `STRIPE_PRICE_PACK30_{CC}` | 1–2 | absent → "Próximamente" | exists in v4 |
| `STRIPE_PRICE_FIRMAS5_{CC}` | 2 | absent → "Próximamente" | 5 signature sends, one-time; ES 14,90 € IVA incl. |
| `STRIPE_PRICE_ABOGADO_ES_M/Y` | 2 | today = legacy 75 € | to 69 € (IVA excl.) — you create the price |
| `STRIPE_PRICE_ESTUDIANTE_ES_M/Y` | 2 | absent | 60-credit plan (D4) |
| `STUDENT_EMAIL_DOMAINS` | 2 | built-in list (`*.edu`, `*.edu.es`, Spanish university domains) | allowlist; else manual approval |
| `STRIPE_PRICE_SEAT_{TIER}_{CC}_{M\|Y}` | 3 | absent → "Hablar con ventas" | per-member add-on (Inicial 59 €, Negocio 49 €, IVA excl.) |
| `EMPRESA_SELF_SERVICE` | 3 | `false` | Empresa checkout on |
| `CREDIT_JOBS_URL` / reuse `CRON_SECRET` | 2 | — | scheduled grant / rollover / expiry jobs (same pattern as `contract-alerts.ts`) |

Stripe prices to create (you, in Stripe, after each phase's review): Pack 30 ES · Firmas 5 ES · Abogado ES 69 €/690 € · Estudiante ES · Seat Inicial ES M/Y · Seat Negocio ES M/Y · Empresa Inicial / Negocio ES M/Y (phase 3).

---

## 10. Conflicts and decisions to confirm (my default in **bold**)

| # | Conflict | Default |
|---|---|---|
| C1 | Reclamación / tutela / estudiantes still sold **per document via legacy Stripe flows** (3 € / 10 €; tutela in COP). Not in v4/D8. | **Phase 2: Estudiantes moves to credits (D4). Reclamación (ES) moves to credits (documento 3) for Particular. Tutela (CO) stays on its legacy flow (LATAM out of scope).** |
| C2 | `/api/reclamacion-cantidades` has **no authentication** and trusts `uid` from the body (anyone can trigger OpenAI calls and write into any user's data). | **Fix in phase 1** with `requirePaidCaller` (security, not optional). |
| C3 | D1 spend order vs D7 overage. | **Overage only after every bucket (incl. packs) is empty.** |
| C4 | Agent answers that produce a document: consulta (1) or documento (3)? | **Charge 1 up front; +2 best-effort top-up when the response is auto-saved as a legal document; never fails the response.** |
| C5 | Actions not in D8: email search/digest/reply, Gmail single analysis, legal-change check, contract extraction, case intake. | **search = 1 · digest = 5 · reply = 3 · Gmail analysis = 5 · legal check = 5 per NDA · contract extraction = 5 · case intake = 5** (all in `CREDIT_COSTS`, `// confirm with partners`). |
| C6 | D4 Estudiante 60 credits vs v4 120 — catalogue, /precios, `credit-grants.ts` change. "No cases, clients or signatures": today Estudiantes already lack cases/clients in nav, but routes aren't server-guarded. | **Change catalogue to 60; add server guard on cases/clients/signatures APIs for `Estudiantes`; "Uso académico" footer on student-generated documents.** |
| C7 | D3 removes `firma-extra` (20 credits) — /precios comparison row, FAQ "¿Qué pasa al agotar el cupo…?", §6 margin table become obsolete. | **Replace with "Pack de 5 envíos · 14,90 €" (ES); LATAM per-country allowance = ⌊ES/2⌋, min 1.** |
| C8 | FAQ "¿Los créditos caducan?" says pack/welcome credits never expire. | **Rewrite per D1 (12 months; plan rollover max 1 month).** |
| C9 | **D5 price change for existing subscribers:** today 75 € **IVA incluido** (≈ 61,98 € net). New price 69 € **IVA no incluido** = 83,49 € with IVA → it's a **price increase** for B2C-taxed buyers and needs prior notice (Stripe + consumer law). | **Dry-run lists them; keep existing on 75 € until you decide the notice; new signups on 69 €.** |
| C10 | D6 seat maximums (Inicial 6, Negocio 20) vs catalogue copy "Hasta 3 / Hasta 10 usuarios"; a Medida "25 o más" leaves 21–24. | **Copy: "3 usuarios (hasta 6 con +59 €/usuario)"; 21+ → "Hablar con ventas".** |
| C11 | B9 webhook grants: annual = 12 months at once (contradicts D2), and the branch would revert billing-status. | **Re-implement on `dev` in phase 2; delete `feat/precios-v4` after.** |
| C12 | "Done when: type-check and lint pass" — **they don't today**: 11 pre-existing `tsc` errors and 108 pre-existing lint errors (many in duplicate `* 2.tsx` files). | **Phase 1 starts with a cleanup commit: fix the 11 tsc errors; for lint, fix errors in files the epic touches and delete the `* 2.*` duplicates (your OK) — or gate on "no new errors".** |
| C13 | `test:rules` needs Java ≥ 21; this machine has 17.0.1. | **You install JDK 21 (`brew install openjdk@21`) before phase 1 ends, or I report rules tests as not run.** |
| C14 | Org detection by email domain (MOBIFORWORK) gives template access to anyone with a verified `@mobilityforwork.es`. With orgs, access = membership (admin-approved). | **Keep the domain rule as a fallback until the MFW org is provisioned (phase 3), then switch.** |

---

## 11. Risks

1. **Credit enforcement on 157 existing users** (Abogados were unlimited). Shadow mode first, admin usage report, then `enforce` per plan only after you look at real numbers.
2. **Rules rewrite (phase 3)** touches every collection → largest regression risk. Mitigation: rules tests per role/scope, personal paths untouched, org paths additive.
3. **Space leakage:** a missed `userId`-only query in org space shows personal data (or vice-versa). Mitigation: `whereSpace` helper + a test that greps for raw `where('userId'` in client helpers.
4. **Vector search** needs a new composite vector index; until built, org RAG is unavailable (fallback: no RAG in org space).
5. **Stripe:** mixed API versions (`2023-10-16` in code, destination on `2024-09-30.acacia`); seat quantity updates need `subscription_items` handling + proration policy.
6. **Webhook ordering:** grants and billing status from separate events; idempotency per event/invoice id (already the pattern).
7. **Browser-charged actions (#5, #6)** can be bypassed by calling the renderer directly — acceptable (deterministic, no AI cost); the charge is for fairness, not cost.
8. **Firestore cost** of rule `get()`s and ledger writes: one ledger doc per action; fine at current volume.

---

## 12. Per-phase file list

**Phase 1 — credit engine (shadow)**
- New: `src/lib/credits/core.ts` (pure: buckets, order, expiry, fair use, breakdown), `src/lib/credits/server.ts` (`consume`, `refund`, `balanceOf`, `grant`), `src/lib/credits/client.ts`, `src/lib/credits/errors.ts`, `src/app/api/credits/consume/route.ts`, `src/app/api/credits/balance/route.ts`, `src/app/api/admin/credits/report/route.ts` + `src/app/(app)/admin/creditos/page.tsx`, `src/components/credits/{CreditBalance,CostLabel,OutOfCreditsSheet,FairUseBanner}.tsx`, `scripts/credits/migrate-legacy-balances.ts`, tests `tests/unit/credits-*.node.spec.ts`, `tests/rules/credits.rules.spec.ts`.
- Changed: `src/lib/pricing.ts` (`CREDIT_COSTS` extended, D1 FAQ copy), routes #1–#4, #7–#14, `tools/nda`, `tools/contrato-servicios`, `tools/generacion`, `tools/analisis`, `tools/extraccion-datos` (drop `consumirCredito`), `src/app/api/creditos/consumir` (delegates to the engine), `api/creditos/bienvenida` (bucket), `UserProfilePanel.tsx`, `firestore.rules`, `firestore.indexes.json`, `.env.example`.

**Phase 2 — grants, renewal, billing rules**
- New: `functions/src/credit-jobs.ts` (daily: annual monthly grants, rollover cap, expiry), `src/app/api/cron/credits/route.ts`, `src/lib/signatures/allowance.ts`, `src/lib/students/verification.ts` + `src/app/(app)/settings/verificacion/page.tsx` + admin approval, `scripts/billing/list-abogado-75.ts`.
- Changed: `functions/src/index.ts` (grants on activation / renewal / cancellation — B9 logic re-implemented), `functions/src/credit-grants.ts` (D2, D4), `src/lib/checkout.ts` (firmas5, estudiante gate), `src/lib/signatures/server.ts` (allowance), `src/lib/pricing.ts` (D3, D4, D6 copy), `/precios` components, `tools/estudiantes`, tests.

**Phase 3 — Empresa core**
- New: `src/lib/orgs/{types,core,server,client}.ts`, `src/lib/space/{context.tsx,server.ts,query.ts}`, `src/app/api/orgs/**` (invite, accept, proposals, members, seats), `src/app/(app)/empresa/{usuarios,consumo}/page.tsx`, `src/components/layout/SpaceSwitcher.tsx`, `scripts/orgs/*`, `tests/rules/orgs.rules.spec.ts`, `tests/unit/orgs-*.node.spec.ts`.
- Changed: every collection helper in §6, `firestore.rules`, `storage.rules`, `firestore.indexes.json`, `src/lib/org-templates/index.ts`, `src/lib/billing/*` (org subject), `src/lib/credits/server.ts` (org subject + member limits), `Rail.tsx`, `UserProfilePanel.tsx`, `/panel`, `/cases`, `/documents`, `functions/src/index.ts` (org subscriptions, seats).

**Phase 4 — external portal**
- New: `src/lib/orgs/externals.ts`, `src/app/(app)/compartido/**`, `src/app/api/orgs/[id]/externals/**`, share dialogs, tests.
- Changed: `documents` / `negotiations` / `signature_requests` sharing (`sharedWith[]`), notifications, rules.

---

## 13. Verification baseline (27 Nov 2026, before any change)

- `npm run type-check`: **11 errors** (pre-existing: `searchParams` possibly null ×4, `agent-v2` `distanceResultField` ×2, `api.disabled/*` ×2, `settings/perfil`, `tools/generacion`, `lib/document-ai.ts`).
- `npm run lint`: **108 errors** in ~30 pre-existing files (including duplicates `* 2.tsx`).
- `npm run test:node`: 412 passing (last run, `dev`).
- `npm run test:rules`: **not runnable here** (JDK 17; needs 21).

---

## Phase 1 — status (branch `feat/empresa-p1-credits`, 30 Nov 2026)

Done: engine (`src/lib/credits/{core,server,route,client,migration,report}.ts`), every billable entry point in §2 wired, rules + indexes, UI (balance, costs, sheet, 80 % banner — hidden unless `CREDITS_MODE=enforce` or `CREDITS_UI=on`), admin report `/admin/creditos`, migration dry-run script, security fix #14.

Changes to this plan made while building it:
- **#14 `/api/reclamacion-cantidades`** has no AI call (it stores the case before the legacy Stripe payment). It now requires the caller's token and only writes their own data; it is not charged (C1 stays phase 2).
- **Fair-use overage is forgiven at the next period** (not repaid from the next grant): it's a tolerance, and simpler to explain. FAQ updated.
- **Legal check** charges only when the model actually runs (NDAs with no applicable rules stay free).
- **Extracción** charges 5 per document (each file is one analysis); the legacy Particular credit stays 1 per batch.
- **Plan credits in phase 1 are lazy:** the first charge of each calendar month (UTC) creates that month's plan bucket from the catalogue, for Abogados (incl. Empresa tiers) with access, and Particular/Estudiante only with a paid v4 subscription. Phase 2 replaces this with grants from billing (anniversary periods, D2).
- **Shadow mode writes the engine state** (buckets are spent, ledger `enforced:false`, `wouldBlock` recorded) so the numbers are realistic; Particular keeps paying the legacy credit. The migration therefore *sets* the non-plan buckets to the legacy balance instead of adding.
- **Pilot users and admins** are never blocked (ledger records them).
- **Lint:** `.eslintignore` excludes the local `* 2.*` copies and the disabled trees (nothing deleted — they're untracked local files); errors in files touched by phase 1 fixed. Full `npm run lint` still reports 92 pre-existing errors in untouched files.

Before switching to `enforce` (your call, not part of phase 1): phase 2 grants (packs, renewals, legacy Autoservicio subscribers), run the migration, Pack 30 Stripe price.

---

## Phase 2 — status (branch `feat/empresa-p2-billing`, 30 Nov 2026)

Done:
- **Grants from billing (D2):** the webhook records the subscription's plan, Empresa tier, country, interval and anchor on `users.billing`. Credits are computed from that state by the app (`syncAccount`): anniversary periods for monthly and annual plans (12 monthly grants, never 12 at once), granted only while `active`/`trialing`; `past_due` keeps the allowance but gets no new grant; cancelled → no grants. Re-anchoring on subscribe closes the lazy calendar month. Triggers: immediate `POST /api/cron/credits {uid}` from the webhook + `creditsDaily` (03:20 Madrid). Lazy grants at charge time stay as a safety net.
- **Packs:** `pack30` / `firmas5` checkouts → durable `credit_grants_inbox/{planId_session}` (server-only) → buckets / signature packs (12 months).
- **Legacy fixes in the webhook:** the 100-credit Autoservicio grant now applies only to legacy subscriptions (a v4 Particular got +100 legacy credits; any renewing Abogado got +100 too).
- **Signatures (D3):** monthly allowance per plan (LATAM ⌊ES/2⌋, min 1), then signature packs; counted on Yousign sends only (own DocuSign free); refunded if the envelope isn't created; 402 `signature_quota` → pack sheet. The 20-credit extra send is gone from the catalogue, /precios and the FAQ.
- **Estudiante (D4):** 60 credits; checkout gate (`studentVerification`, server-only) — instant for a verified university login email, else manual review in `/admin/estudiantes`; rules block cases/clients for Estudiantes; "Uso académico" mark on Word/PDF saved from an Estudiante account. Signatures were already Abogados-only.
- **D5:** checkout already uses `STRIPE_PRICE_ABOGADO_ES_M/Y`; the 69 € display is behind `NEXT_PUBLIC_ABOGADO_ES_V4`; `scripts/billing/list-abogado-75.ts` is read-only (no apply mode — C9 needs customer notice).
- **D6:** seats (3→6 at +59 €, 10→20 at +49 €, no credits), /precios row and the "a partir de 7 usuarios te conviene Negocio" FAQ, computed from the catalogue. Seat purchase is phase 3.

Changes to the plan:
- Grants are **state-based** (recomputed from `users.billing`), not event-based: a lost webhook can't lose credits — the daily job recovers it.
- The legacy Estudiantes per-document flow (`tools/estudiantes`, Cloud Function generation) is untouched and its PDFs don't carry the academic mark yet; it goes away when the 60-credit plan is sold.
- Rules tests for students (`tests/rules/students.rules.spec.ts`) written, not run (JDK 17).

## Phase 3 — status (branch `feat/empresa-p3-orgs`, 30 Nov 2026)

**Storage model (changed from §6):** org records live in the same collections with `userId`/`ownerId` = `org:{orgId}` (the *owner key*), plus `orgId` and `createdBy`. Personal queries and rules (`userId == uid`) can never return org data, a member who leaves loses access, and no backfill is needed. Browser list queries filter on `orgId` (scope `assigned`: `assignees array-contains uid` ∪ `createdBy == uid`) so the rules can be proven; server code (Admin SDK) queries by owner key and checks `recordAllowed` (src/lib/orgs/core.ts — the same rule as firestore.rules).

Done:
- `src/lib/orgs/{core,server,emails,route,usage,pending-invite}.ts`: roles (owner/admin/editor/viewer), scope (all/assigned), seats (D6: included + extra ≤ tier max; open invites hold a seat), domain proposals (verified email, public providers never; admin approves — D10), invites (hashed token, 14 days, same verified email = consent), member monthly credit limits, manual provisioning (D9).
- Routes: `/api/orgs/me`, `/space`, `/invite/{token}`, `/proposals`, `/{orgId}` (settings), `/{orgId}/members[/uid]`, `/invites[/id]`, `/proposals/{uid}`, `/assignees`, `/usage`; `/api/admin/orgs` (dry-run unless `apply`). Scripts: `scripts/orgs/provision-org.ts`, `provision-mobiforwork.ts` (dry-run default).
- Two spaces: `users.activeSpace` + `users.orgIds` (server-only), `SpaceProvider` / `useSpace()` (personal fallback outside the shell), switcher + "Únete a {Empresa}" in the profile panel, effective profile Abogados + org tier in an Empresa space, org billing gates the org space (`OrgBlockedNotice`), page remount on switch.
- Every client helper and every server route that owned data by `userId` follows the active space: cases, clients, documents (+ Storage `orgs/{orgId}/…`), folders, conversations (`orgs/{orgId}/conversations`), contracts (+ alerts to the creator), NDA checks, signature requests (providers act for the person; org signature allowance), negotiations, data requests, email assistant, agent tools + RAG, client import, sidebar, notifications (tagged `orgId`).
- Shared credit pool: org subject `o_{orgId}` (plan grant from org billing / contract; a Medida `monthlyCredits` / `signatureAllowance`), member limit (`member_limit`, enforce only), `/api/credits/balance` shows the active space's pool, daily job syncs orgs.
- Org templates by membership (`orgs/{id}.templates.nda`); the verified-domain rule stays as the personal-space fallback until MOBIFORWORK is provisioned (C14).
- Pages: `/empresa/usuarios`, `/empresa/consumo`, `/empresa/invitacion/{token}`; case assignment on Empresa cases.
- Rules: org helpers + every collection, `orgs`/`members`/`conversations`, org credit reads, `users.orgIds/activeSpace` server-only; Storage `orgs/{orgId}/**` (cross-service rules: grant the Storage service agent Firestore access on first deploy). Indexes: org signature requests, org ledger.
- Tests: `tests/unit/orgs-core.node.spec.ts` (16), `tests/unit/space-queries.node.spec.ts` (leakage guard), `tests/rules/orgs.rules.spec.ts` (not run — JDK 21), `tests/e2e/empresa-invite.e2e.spec.ts`.

Deferred to the Stripe step (agreed): Empresa self-service checkout (`EMPRESA_SELF_SERVICE`), extra-seat purchase (`STRIPE_PRICE_SEAT_*`), org subscriptions/packs in the webhook. Until then orgs are provisioned by hand (`billing.source = 'manual'`) and extra seats are set by an Avocat admin (`extraSeats`).

Known limits: Microsoft import and DocuSign/Gmail/Outlook connections stay personal (integrations are per person); moving an existing document into an assigned case doesn't copy the case's assignees (re-save assignment); legacy per-document flows (tutela, estudiantes) stay personal.

## Phase 4 — status (branch `feat/empresa-p4-portal`, 30 Nov 2026)

Externals (clients, partners, providers) review, comment and sign what an Empresa shares; they never take a seat, never spend credits and never generate.

- Data: `org_externals/{id}` (top-level with `orgId` instead of `orgs/{id}/externals`, so the portal finds a person by email without a collection-group index): email, name, relationship (client/partner/provider, shown with the org's own labels), role (viewer/signer), status, uid (linked on first portal visit), clientId. `documents` / `negotiations`.`sharedWithEmails` (server-only; protected in rules), `document_comments/{id}` (server-only).
- Limits: `externalsLimit` from the tier (25 / 250 / unlimited); removed externals don't count; removing one strips it from every share list.
- Access: by VERIFIED email only, through `/api/shared/*` — the email must be an active external of the record's org AND in the record's share list (`sharedVisible`). No rules path for externals.
- Portal `/compartido` ("Compartido conmigo"): documents (view/download, comment thread), Pendientes de firma (fresh `/firma/{token}` link minted for the verified signer; Yousign), negotiations (fresh review link added to `tokenHashes`). Free guest sign-up `/signup?compartido=1`; return after login.
- Members: `/empresa/externos` (owner/admin give/remove access, role, relationship, from a client; editors see the list), «Compartir» on document previews and Empresa negotiations, external comments visible to members with replies; notifications `shared` (external with an account) and `doc_comment` (to the document's creator, tagged with the org). Profile menu: «Externos» (org space), «Compartido conmigo» (anyone who is an external).
- Tests: `tests/unit/externals.node.spec.ts`, `tests/e2e/portal.e2e.spec.ts`, rules additions in `tests/rules/orgs.rules.spec.ts` (not run — JDK 21).

Limits: DocuSign signatures open from the DocuSign email (no portal link); externals can't upload (D10); sub-clients managed by partners are out of scope (phase 5).
