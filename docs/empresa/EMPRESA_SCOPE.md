# Avocat Empresa: scope

**Source:** «Avocat · Empresa y precios», partners' session (19 slides, 12 Nov 2026), checked against the code on `dev` (27 Nov 2026).
**Status:** scope only. Nothing is implemented beyond what "Today in the code" lists.

---

## 1. What Empresa is
Empresa is a fourth profile next to Abogado, Particular and Estudiante. It is an **organisation from any sector**, not only a law firm. Avocat handles the legal side of each of its relationships.

| | Law firm | Company (any sector) |
|---|---|---|
| Clients | The firm's clients | The business's clients |
| Partners | Associated firms | Distributors, allies |
| Suppliers | Experts, *procuradores* | Logistics, IT, services |

## 2. Hierarchy
```
Empresa  (gives access to everyone below)
├── Members        staff, associates          generate and operate
└── Externals                                 review and sign
    ├── Partners   business allies
    │   └── Sub-clients   a partner's clients (via the partner)
    ├── Clients    Empresa's direct clients
    └── Suppliers  from any sector
```

## 3. Two service levels
| Level | Who | Can | Credits |
|---|---|---|---|
| **Operate** | Empresa and members | Generate documents, manage cases and deadlines, use the agent and analysis, invite people and manage access | Spend credits |
| **Review and sign** | Partners, clients, suppliers, sub-clients | See what the Empresa shares, review documents, take part in signatures. **They don't generate documents.** | Minimal spend |

Possible later step: let externals generate documents if there is a business case.

## 4. Access model: who × role × scope
Every user in an Empresa answers three questions:
- **Who (relationship):** member · partner · client · supplier (· sub-client)
- **Role:** owner · admin · editor · reader · signer
- **Scope:** the whole Empresa · assigned cases · only what is shared with them

*Example:* María · partner · signer · only what is shared with her.

| Who | Sees | Can |
|---|---|---|
| Owner / admin | Everything, and manages access | Everything |
| Members | The whole Empresa or their assigned cases | Generate and operate |
| Partners | What the Empresa shares with them | Review and sign |
| Clients | Their own documents | Review and sign |
| Sub-clients | Their own documents, through the partner | Review and sign |
| Suppliers | Their own documents and tasks | Review and sign |

## 5. How users join
- **Same email domain:** a user with `@domain` of the Empresa → Avocat *proposes* them as a member → the admin confirms.
- **The email already has an account:** the user decides whether to link it. **No account is linked without the user's consent.**
- **One identity, two spaces:** one login, and the user switches space with one click.
  - *Personal account:* their profile (Abogado / Particular / Estudiante), their credits and plan, their documents.
  - *Empresa space:* the role the Empresa gives them, the Empresa's credits, the Empresa's documents.
  - **Data never mixes.** If they leave the Empresa, they keep their own data; Empresa data stays with the Empresa.

## 6. Panels
| Panel | Reuses | New |
|---|---|---|
| Empresa admin | Lawyer panel, KPIs, deadlines | Users and access, credit consumption |
| Member | Cases, agent, documents, repository | Filtered by assigned cases |
| Externals (portal) | — | Read-only repository, pending signatures |
| Individuals | Current panels | Credit balance, space switcher |

## 7. Payment model (from the PDF)
- **Paid:** members who operate. **Included:** externals who review and sign ("Invitar no cuesta").
- **Credits:** a shared pool for documents and signatures, with limits.
- **Annual billing:** −15 %.
- **One credit engine for all four profiles:**
  - Abogado: monthly credits in the plan.
  - Empresa: shared pool.
  - Particular and Estudiante: prepaid packs (the PDF recommends packs, valid 12 months, priced in € and in documents, no subscription).
- **Credit cost per action (illustrative):** document 1–3 · case analysis ~3 · agent and OCR per message or page · signature per send.

### Differences from Precios v4 (16 Nov, after the PDF; `src/lib/pricing.ts`)
| Topic | PDF (illustrative, 12 Nov) | Precios v4 (built in `dev`) |
|---|---|---|
| Empresa Inicial | 199 €/mes · 3 members · **+59 € per extra member** · 600 credits · 25 externals · signatures by usage | 179 €/mes · 3 members · 2.000 credits · 25 externals · 20 sends |
| Empresa Negocio | 499 €/mes · 10 members · **+49 € per extra member** · 2.500 credits · 250 externals · partners · **audit log** | 490 €/mes · 10 members · 8.000 credits · 250 externals · 60 sends |
| Corporate / a medida | Annual contract · negotiated members · committed credits · unlimited externals · **SSO · DPA · SLA** | «Empresa a medida», contact only, 25+ users |
| Annual | −15 % | 10 × monthly (≈ −16,7 %) |
| Extra members | Paid add-on per member | Not modelled |
| Particular | Packs: 1 doc 12 € · 3 docs 29 € · 10 docs 79 € | Subscription 9,90 €/mes · 60 credits, plus Pack 30 at 7,90 € |
| Estudiante | Packs: 5 docs 12 € · 20 docs 39 € · semester pass ? € | Subscription 6,90 €/mes · 120 credits |
| Credit cost | Document 1–3 · analysis ~3 · agent per message | D8: consulta 1 · documento 3 · análisis 5 · firma extra 20 |

**To confirm:** which numbers are final. My assumption is that v4 is the later decision for prices, and the PDF is the reference for the Empresa model (sections 1–6).

## 8. Roadmap (PDF slide 16)
| # | Phase | Content | When |
|---|---|---|---|
| 0 | Decide | Prices, credit value, legal | Now |
| 1 | Credits | One wallet, packs | Now |
| 2 | One app | Unified panels, design v4 | Later |
| 3 | Empresa | Members, roles, invitations, two spaces | Later |
| 4 | Portal | Externals: review and sign | Later |
| 5 | Partners | Sub-clients per partner | Afterwards |
| 6 | Corporate | SSO, audit, SLA | Afterwards |

> «Créditos primero: ingresos rápidos y Empresa los necesita igual.»

## 9. Open questions (PDF slides 17–18) and what the code already implies
| # | Question | Today |
|---|---|---|
| 1 | Which e-signature provider? | Yousign is integrated (Firma Avocat). `SIGNATURE_PROVIDER_LIVE` is still off. |
| 2 | Can externals comment or upload annexes? | Open |
| 3 | Same domain: only propose, or add automatically? | PDF leans to "propose + admin confirms" |
| 4 | Can a user be in several Empresas? | Open. It affects the data model (membership as its own collection either way). |
| 5 | Do partners manage their own sub-clients? | Open (phase 5) |
| 6 | Spain only, or LATAM too? | v4 has prices for ES, CL, MX, CO and PE. Only one Stripe price exists (Abogado ES). |
| 7 | Real AI cost per document, analysis and message? | Open. Needed to fix the credit value. |
| 8 | Credit packs for Particular and Estudiante? | v4 = subscription + Pack 30. PDF = packs only. **Conflict.** |
| 9 | 12-month validity? Refund rule? | Open |
| 10 | Empresa plans at 199 €, 499 € and a medida? | v4 = 179 € and 490 € |
| 11 | Signatures included or charged per send? | v4 = included sends + extra at 20 credits (below Yousign's cost in 18 of 20 cases) |
| 12 | Externals per plan? | v4 = 25 / 250 / unlimited (matches the PDF) |

## 10. Today in the code (27 Nov 2026)
- **Empresa:** a single `Abogados` user with `planTier`. There is no organisation, member, role, invitation, space switcher or externals portal.
- **Ownership:** every collection is keyed by `userId`, and the Firestore and Storage rules are owner-only.
- **Existing hooks:**
  - `Negotiation.orgId` (always `null`);
  - `orgNdaTemplateFor` (per-org NDA template, pilot);
  - Firma Avocat signature requests already invite external signers by email and link.
- **Credits:**
  - `creditos_*` fields on `users/{uid}`;
  - only `Autoservicio` spends, 1 per action;
  - the agent spends nothing;
  - the v4 webhook grants (B9) are still unmerged on `feat/precios-v4`.
- **Payment gate:** `src/lib/billing/access.ts`, per user. It will need a per-organisation path.
- **`/productos/empresas`** promises shared credits (marked live), team invitations, roles and two spaces (marked soon).
