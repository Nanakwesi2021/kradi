# KREDI Morocco — Phase 4 report

Merchant operations, customer experience and transaction workflow. Date: 2026-10-04. Version 0.4.0.

**Final state:** `tsc` clean, ESLint clean, `next build` passes, **134 tests pass** (85 from Phases 2–3 + 49 new), 4 scale tests pass when run with `PERF=1`. Everything below marked "verified" has a test or a browser check behind it; anything without one says so.

Environment limits that still apply: the sandbox cannot run a PostgreSQL server, so all tests run on PGlite (in-process PostgreSQL 17, which serialises transactions); there is no SMS provider; screen-reader testing was structural (accessibility tree), not with VoiceOver/TalkBack.

---

## 1. Phase 3 audit (done first)

| Area | Result |
|---|---|
| Ledger, chain, immutability | 7 invariants re-run on 3 seeds × 400 random operations: pass. Append-only, chain and tenant FKs enforced by the database. |
| Accounts, balances, limits, idempotency, reversals | `tests/financial/*` 24 tests pass. |
| Authorization, tenant isolation | `tests/security/financial-security.test.ts`, `tests/integration/tenancy-roles.test.ts` pass. |
| API contracts, error handling | Envelope and translated errors verified on every money route. |
| Build | `next build` passes (it had not been re-run after Phase 3). |

**Issues found in the Phase 3 code, by severity**

| Sev | Issue | Root cause | Fix |
|---|---|---|---|
| P0 | none | | |
| P1 | A restricted (suspended) account could not be paid off | `postLocked` refused every type when status ≠ active | Credit refused, payment accepted; closed refuses both. Test: `customers.test.ts` "restricted account". |
| P1 | Receipt showed "SMS prévu" from the shop setting, not the real message | No link between transaction and message | Message state per transaction (`messageStateForTransaction`). |
| P1 (known, open) | Real concurrent posting on PostgreSQL not proven | PGlite serialises | Unchanged: row lock + unique `(account_id, account_seq)` make a race fail rather than corrupt, but a test on a real server is still owed (see §8). |
| P2 | Shop history cursor skipped rows written in the same millisecond | Cursor serialised `created_at` through a JS `Date` (ms) | Cursor keeps the PostgreSQL text value (µs). Mutation check: old cursor returned 38/45 rows, new 45/45. |
| P2 | Activité day nets counted corrected lines | Summed every row | Only lines still standing are added. |
| P2 | Arabic "À jour" label read "مخلّص" (paid off) for customers who still owe | Translation | "فالوقت"; "مخلّص" now means settled. |
| P2 | Notification language was the merchant's, not the customer's | Locale taken from the request | Customer preference first, then the merchant's. |
| P3 | One active shop per user, chosen silently by membership date | MVP design | Documented (§8). |

---

## 2. Evidence report (§57)

Tests named `file › test`. "Browser" = verified in the running app (375×812, French and Arabic).

### Customer management
| Item | Result | Evidence |
|---|---|---|
| Create customer | Verified. Name + phone only; note and limit optional; staff limited to shop default. 5 interactions. | `customers.test.ts › creates with name + phone only`; browser FR + AR |
| Duplicate detection | Verified. Same phone = hard stop returning the existing account (whatever the name, e.g. "Ahmed" vs "Ahmed Benali"); similar name = soft warning with "C'est lui / C'est quelqu'un d'autre"; Arabic spelling variants caught. | `customers.test.ts › same phone…`, `› similar name…`, `› Arabic names…` |
| Search | Verified. Name (case/accent/Arabic folded), phone digits, reference; tenant-scoped; cursor-paginated (120 customers walked exactly once in both orders). | `customers.test.ts › finds by folded name…`, `› cursor pagination…` |
| Profile | Verified. Identity, balance, limit, available, status word + icon, note, last payment, 3 latest lines, last 3 messages with real status; edit (owner/manager). | Browser; `customers.test.ts › owner edits name and note; staff cannot` |

### Credit
| Item | Result | Evidence |
|---|---|---|
| Create credit | Verified through the API and the UI (5 interactions from the profile). Confirmation shows customer, current balance, credit, new balance, limit, available, and the time the balance was re-read from the server. | `scenarios.test.ts › 1.`; browser |
| Credit limit | Verified. Refused above the limit; override = permission + shop setting + reason; staff never. "Limite atteinte" status. | Phase 3 tests + `customers.test.ts › status labels` |
| Balance | Verified equal everywhere: profile, confirm sheet, receipt, customer dashboard, history; reconciliation matches after every scenario. | `scenarios.test.ts › 2.` (merchant and customer see 450,00) |

### Payments
| Item | Result | Evidence |
|---|---|---|
| Partial payment | Verified (300 → 200 in the UI, 450 → 350 in tests). | `scenarios.test.ts › 3.`; browser |
| Full payment | Verified → balance 0, status "Soldé", SMS "Votre compte est soldé". | `scenarios.test.ts › 3.`; `notifications.test.ts › payment, settled payment…` |
| Payment status | Method shown explicitly (cash, the only enabled method); overpayment refused. | `scenarios.test.ts › 3.` |

### Reversal
| Reversal | Verified. Authorised roles only; original stays visible and linked; balance recalculated (200 → 150 with replacement 250 in the UI); customer never sees the intermediate negative balance. | `scenarios.test.ts › 4.`; browser |

### QR
| Item | Result | Evidence |
|---|---|---|
| QR generation | Verified. Opaque 192-bit token, hash stored, 5-minute expiry, "Nouveau QR". Payload contains no phone, name, balance or id. | `qr-transactions.test.ts › customer shows QR…` |
| QR scan | Verified through the API. Camera scanning itself was not exercised (no camera in the test browser). | same |
| Security | Verified: single use (replay → `QR_USED`, two simultaneous scans → one wins), foreign shop looks unknown, expired refused, 30 scans/min/user, all audited. | `qr-transactions.test.ts › is single use…`, `› expired, foreign-shop…`, `› rate-limited` |

### Offline
| Item | Result | Evidence |
|---|---|---|
| Offline transaction | Verified in the browser (Arabic): banner after 3 s, confirm sheet says "last known balance", result screen says "Saved on this phone", "expected balance", pending badge. Never "completed". | Browser |
| Synchronization | Verified: on reconnect the queue synced, the screen switched to the server reference (K-4C4CK2T7), ledger row `source = offline_sync`, device time kept. | Browser + `scenarios.test.ts › 5.` |
| Duplicate protection | Verified: same batch sent twice → `applied` then `replayed`, one row; triple submission → one transaction. | `scenarios.test.ts › 5.`, `› 6.` |

### Notifications
| Item | Result | Evidence |
|---|---|---|
| Credit notification | Verified: from the event, with shop, date/time, amount, new balance, reference; in the customer's language. | `notifications.test.ts › credit → event → queued → sent…`; browser dev outbox |
| Payment notification | Verified, including the "settled" variant. | `notifications.test.ts › payment, settled payment…` |
| Failure handling | Verified: provider failure → retries with backoff → FAILED after 5 attempts; balance unchanged and reconciled; no provider → "skipped: provider unavailable"; opt-out respected even after queueing; "delivered" only from a signed receipt; one event never yields two messages. | `notifications.test.ts` (14 tests) |

### Localization
| Item | Result | Evidence |
|---|---|---|
| Arabic | Verified: home, new customer, profile, amount entry, confirm, receipt, offline/pending, sync toast; RTL mirroring, LTR numbers/phones, directional icons; Arabic error messages, receipt and SMS. | `scenarios.test.ts › 8.`; browser |
| French | Verified across all flows above. Page titles now localised in both languages. | Browser |

### Accessibility
| Item | Result | Evidence |
|---|---|---|
| Keyboard | Verified on the credit flow: digits from the keyboard, Enter continues, confirm sheet is a modal `<dialog>` with focus trapped, Escape closes; focus starts on the sheet so a held key cannot confirm. | Browser |
| Screen reader | Structural only: every control has an accessible name, one `h1` per page, decorative SVGs hidden, live regions on results and errors, `aria-modal` sheets labelled by the customer's name. Not tested with VoiceOver/TalkBack. | Browser audit script on 6 screens |
| Touch targets | Fixed and re-checked: "Tout voir" links (19 px → 44 px), inline links in detail rows, segment tabs (40 → 44 px). | Browser audit |

### Security
| Item | Result | Evidence |
|---|---|---|
| Tenant isolation | Verified on every new endpoint; same phone in two shops leaks nothing. | `security.test.ts`, `scenarios.test.ts › 7.` |
| Authorization | Verified: staff cannot edit/restrict customers, correct, override; customers reach no merchant endpoint. | `security.test.ts › IDOR…`, `› a customer reaches none…` |
| IDOR | Verified: receipts, detail, PATCH account, preferences (no id in URL), history filters. | `security.test.ts` |
| QR security | See QR above. | |

### Performance (PGlite in-process, laptop; medians in ms, p95 in brackets)
| Operation | 100 cust / 1k tx | 1k / 10k | 10k / 100k |
|---|---|---|---|
| Customer search (name contains) | 3.5 (4.0) | 4.7 (5.7) | 24.4 (29.4) |
| Customer search (name prefix) | 3.4 | 2.8 | 2.8 |
| Customer search (phone) | 3.0 | 4.5 | 24.1 |
| Customer list, first page | 3.9 | 2.6 | 2.2 |
| Customer list, 5 pages deep | 16.9 | 14.8 | 14.0 |
| Customer profile | 9.6 | 6.7 | 5.0 |
| Account history page | 7.7 | 5.6 | 4.5 |
| Shop history page | 9.0 | 7.6 | 6.8 |
| Shop history, filtered (payments today) | 9.2 | 8.8 | 7.2 |
| Shop history, 5 pages deep | 44.7 | 45.2 | 37.5 |
| Dashboard | 22.3 | 54.2 | 43.9 |
| QR issue + resolve | 14.6 | 12.1 | 10.6 |
| Post credit / payment | 13.7 / 12.4 | 13.3 / 12.5 | 9.7 / 9.7 |
| Reconciliation (all accounts) | 308 | 2 260 | 19 261 |

Raw data: `docs/perf/phase4-scale.json`. Every account reconciled before measuring.

---

## 3. Interactions (§43), measured in the browser

| Task | Target | Measured | Path |
|---|---|---|---|
| Customer lookup | ≤ 3 | 2 | Paiement → tap customer in "Récents" (or type 2+ letters) |
| Create customer | ≤ 5 | 5 | Ajouter un client → name → phone → (tap field) → Créer |
| Add credit | ≤ 5 | 5 | Crédit (profile) → 3 → 00 → Ajouter → Confirmer |
| Record payment | ≤ 5 | 4 | Paiement → customer → 100 preset → Enregistrer |
| View balance | ≤ 2 | 1–2 | Home shows the shop total; Carnet → customer |

The payment has no separate confirmation sheet: the button itself states the amount and "Il restera …" is shown above it. It meets the 5-tap target and the server re-checks; kept as approved in Phase 1.

---

## 4. Screen-by-screen audit (§58)

Common to all merchant screens: data from server components or `/api/*` through the envelope; authorization by session → shop membership → permission, enforced in the domain services; FR and AR; mobile 375 px verified; desktop shows the same single column centred (checked on Activité at 1113 px, no overflow). Loading = route-group skeletons (S02, added in this phase: there were none before); error = `error.tsx` with retry (S07); offline = banner + queue.

| Screen | Route | API / data | Auth | Primary / secondary | Empty | Offline | Tests |
|---|---|---|---|---|---|---|---|
| Home | `/m` | `getMerchantDashboard` | merchant (totals: owner/manager) | Crédit, Paiement / Carnet, notifications, pending-actions banner | "Votre carnet est prêt" + Add customer | banner; figures from last render | browser; `tenancy-roles` |
| Carnet | `/m/carnet` | `GET /api/customers` (cursor) | customer.read | open customer / filters, load more | S01 | cached page | `customers.test.ts` |
| Choose customer | `/m/sale/customer` | search + recents | customer.read | select / scan, new | "no results + create" | — | browser |
| New customer | `/m/customers/new` | `POST /api/customers`, `/similar` | customer.create | Créer / open existing, "someone else" | — | needs network (duplicate check is server-side) | `customers.test.ts` |
| Customer profile | `/m/customers/[id]` | `getAccount`, ledger, messages | customer.read; edit: customer.update | Crédit, Paiement / Rappel, Limite, Historique, edit | "Aucune opération" | last render | browser; `customers.test.ts` |
| Amount (credit) | `/m/sale` | — | credit.create | Ajouter / note, items | zero disabled | works offline | browser |
| Confirm credit | sheet | `GET /api/accounts/:id` (fresh), `POST …/credit` | credit.create; override: credit.overLimit | Confirmer / change amount, override with reason | — | "last known balance", queued | browser; `scenarios 1, 6` |
| Payment | `/m/customers/[id]/pay` | `POST …/payment` | payment.record | Enregistrer / presets | "ne doit rien" | queued | browser; `scenarios 3` |
| Receipt / detail | `/m/tx/[id]` (`?view=detail`) | `getReceipt`, message state, `…/receipt` | customer.read; correct: tx.reverse | Terminé / account, share (WhatsApp, SMS, download, native), Corriger | — | — | browser; `qr-transactions › detail and receipt` |
| History | `/m/customers/[id]/history` | `GET …/ledger` (seq cursor) | customer.read; correct: tx.reverse | open line / correct (owner/manager) | "Aucune opération" | — | `ledger-engine` |
| Activité | `/m/activity` | `GET /api/transactions` filters | customer.read | open line / type, period, state, clear | "Aucune opération avec ces filtres" | — | `qr-transactions › filters` |
| Notifications | `/m/notifications` | disputes + messages | merchant | open dispute / open line | "Aucune notification" | — | browser |
| Pending / Sync | `/m/pending/[op]`, `/m/sync` | IndexedDB queue, `POST /api/sync` | merchant | Terminé / retry, override with reason, discard | "Tout est envoyé" | core of the screen | browser; `scenarios 5` |
| Scanner | `/m/scan` | `POST /api/qr/resolve` | qr.scan | scan / search by name | camera denied/unsupported text | needs network | `qr-transactions` |
| Customer dashboard | `/c/a/[id]` | `requireOwnAccount`, ledger | own phone | Payer / QR, history, profile | "Aucune opération" | — | browser; `scenarios 2, 3` |
| Customer history / detail | `/c/a/[id]/history`, `/tx/[id]` | `myLedger` | own phone | report a problem | — | — | `tenancy-roles` |
| Customer QR | `/c/a/[id]/qr` | `issueCustomerQr` | own phone | Nouveau QR | — | needs network | browser; `qr-transactions` |
| Customer profile | `/c/profile` | `/api/me/preferences` | own phone | SMS on/off, language, logout | — | — | browser; `security › preferences` |

---

## 5. UX validation (§54)

Done on the running app as a first-time merchant (French) and an Arabic-speaking merchant, then as the customer.

| Question | Finding |
|---|---|
| New merchant understands the dashboard? | Yes: empty state leads to one action; after the first operation the three figures and two verbs are self-explanatory. |
| Create a customer unaided? | Yes, 5 interactions. Friction: the optional note field adds a second block of help text; shortened during the review. |
| Record credit quickly? | Yes, 5 interactions; the confirm sheet now says when the balance was checked. |
| Record a repayment? | Yes, 4 interactions; presets ("Tout · 300,00", 100, 50) do most of the work. |
| Understand the balance? | Yes, one large figure with "vous doit"; status always a word + icon. Fixed: Arabic "up to date" said "paid off". |
| Customer understands what they owe? | Mostly. Fixed: after a correction the customer saw "Vous devez −100,00 MAD" (an intermediate figure). Remaining: the reversal and its replacement still show as two lines (D-09 grouping not done). |
| Recover from an error? | Yes: translated messages with retry; conflicts keep the operation with two explicit choices. |
| Poor connectivity? | Yes, end to end in the browser, with honest wording at each step. |
| Arabic user, complete flow? | Yes. Page titles were French in Arabic mode; fixed. |
| Low-literacy user? | Icons + colour + words on every status; amounts large; but reading is still required on the correction sheet (4 reasons) and in the sync centre. Needs field testing (Phase 5). |

Other UX fixes made during the review: profile edit button moved to the header (the name was squeezed), message status no longer truncated, receipt amounts no longer cut, Activité filter panel no longer overflowed on small phones, payment method line.

---

## 6. Final report (§60)

### Completed (verified)
Merchant dashboard on real data with pending actions · customer search (FR/AR folding, phone, reference, cursor) · customer creation with hard and soft duplicate checks · profile with notes and restrict/reactivate · credit and payment workflows on the Phase 3 engine (no parallel logic) · confirm sheet with fresh balance · transaction history with server-side filters · transaction detail · receipts from the ledger with WhatsApp/SMS/download/native share · single-use QR · customer dashboard, history, preferences · event-driven notifications with retries, opt-out, honest statuses and delivery receipts · offline/sync with clear states and network indicator · localised titles · accessibility fixes · analytics foundation · scale tests.

### Partially completed
- **SMS delivery:** the pipeline is complete and tested with a test provider and the dev outbox; there is no production SMS/WhatsApp provider, so production messages are recorded as skipped. WhatsApp exists only as a preference field.
- **Notification centre for customers:** customers get SMS; there is no in-app message list for customers.
- **Screen reader:** structural audit only.
- **Transaction completion rate:** `flow_abandoned` is defined but not emitted.
- **Correction display:** negative intermediate hidden; grouping into one "Correction" row (Phase 1 D-09) not done.
- **Customer filter in Activité:** supported by the API (`account=`), no picker in the UI (the customer's own history covers it).

### Not started (deliberately deferred)
Multi-shop switcher (one active shop per user) · "frequent customers" list (recents only) · online customer payment (no provider approved) · cold-start offline (service worker) · push notifications · PDF statement.

### Bugs found
| Sev | Bug | Root cause | Status |
|---|---|---|---|
| P1 | Restricted accounts could not be paid off | Status check covered both directions | Fixed, tested |
| P1 | Receipt "SMS prévu" not tied to a real message | No link | Fixed |
| P2 | History cursor skipped rows | ms truncation | Fixed, mutation-tested |
| P2 | Day nets included corrected lines | Sum of all rows | Fixed |
| P2 | Arabic status meant "paid off" | Translation | Fixed |
| P2 | Customer saw a negative balance after a correction | Intermediate `balance_after` displayed | Fixed (hidden); grouping open |
| P3 | French page titles in Arabic | Static metadata | Fixed (`pageTitle`) |
| P3 | Filter panel overflow, cut amounts, small links | CSS | Fixed |
| P3 | Arabic SMS contained bidi control characters | UI translator isolates | Stripped in SMS |
| P2 | No loading state while a server screen rendered (blank on slow networks) | No `loading.tsx` | Skeletons for merchant and customer route groups |
| P3 | Confirm sheets opened with focus on a control (SMS switch), so a held key could toggle it | `showModal()` default focus | Focus starts on the sheet; repeated Enter ignored on keypads |

### Security findings
| Sev | Finding | Remediation |
|---|---|---|
| Medium | A photographed customer QR could be reused for 5 minutes | Single use (`consumed_at`), audited |
| Low | No limit on QR resolution attempts | 30/min per merchant user |
| Low | Analytics could store whatever a caller passed | Allow-listed names, keys and value shapes |
| Info | Notes may hold personal data | 200 chars, help text against judgements, note text kept out of audit metadata |
| Info | Webhook and cron endpoints | Disabled (404) without secrets; HMAC / bearer with constant-time comparison |
| Info | Same phone in two shops | No duplicate oracle across shops (tested) |

### UX findings
See §5. Open: correction grouping, low-literacy field test, onboarding link needs `APP_URL` in production.

### Performance findings
- Customer list was sorted against index order (21 ms/page at 10k, 111 ms for 5 pages) → fixed to 2.2 / 14 ms.
- Contains-search on name or phone is a scan within the shop: 24 ms at 10k customers. Fine at hanout scale; add `pg_trgm` GIN indexes on PostgreSQL if a shop exceeds ~50k customers.
- Dashboard ~45–55 ms, dominated by the aggregates; acceptable, cacheable later.
- Reconciliation ~2 ms per account (19 s for 10k): admin-only, should run as a background job.
- Numbers are from PGlite in process; a networked PostgreSQL adds round trips. Not measured against production.

### Files changed
New: `src/app/m/(tabs)/loading.tsx`, `src/app/m/(flow)/loading.tsx`, `src/app/c/loading.tsx` (skeletons while a screen renders), `src/lib/search.ts`, `src/server/background.ts`, `src/server/domain/analytics.ts`, `src/server/domain/receipts.ts`, `src/client/metrics.ts`, `src/features/customers/CustomerEditSheet.tsx`, `src/features/receipts/ReceiptShare.tsx`, `src/features/portal/SmsPreference.tsx`, API routes below, `drizzle/0005_phase4_operations.sql`, tests below, `docs/financial-metrics.md`, `docs/product-metrics.md`, `docs/perf/phase4-scale.json`, this report.

Modified: `src/server/db/schema.ts`; domain `customers.ts`, `ledger.ts`, `notifications.ts` (rewritten), `portal.ts`, `qr.ts`, `dashboard.ts`, `sync.ts`, `events.ts`, `audit.ts`; `src/server/api/handler.ts`, `query.ts`; `src/server/auth/permissions.ts`, `service.ts`; `src/server/errors.ts`, `page.ts`; `src/lib/validation.ts`, `errors.ts`; `src/client/api.ts`, `offline/SyncProvider.tsx`; components `Header.tsx`, `Icon.tsx`, `Rows.tsx`, `Sheet.tsx`; features `LedgerList.tsx`, `NewCustomerForm.tsx`, `PaymentScreen.tsx`, `QrAutoRefresh.tsx`, `ConfirmCreditSheet.tsx`, `Keypad.tsx`, `SaleScreen.tsx`, `types.ts`, `useMoneySubmit.ts`, `MerchantChrome.tsx`; pages: activity, home, profile, history, tx, notifications, customer dashboard/profile/QR/detail, and every page's title; `globals.css`; `i18n/fr.ts`, `i18n/ar.ts`; `tests/helpers.ts`, `tests/integration/ledger.test.ts`; `README.md`, `CHANGELOG.md`, `docs/decisions.md` (ADR-011 to 021), `.env.example`, `package.json` (0.4.0).

### Database changes
`drizzle/0005_phase4_operations.sql`:
- `notification_status` + `delivered`; `notifications` + `event_id` (unique), `account_id`, `transaction_id`, `next_attempt_at`, `delivered_at`, indexes on status/next attempt, transaction, provider reference.
- `customers` + `sms_opt_out`, `whatsapp_opt_in`, `preferred_locale`.
- `customer_accounts` + `name_search` (backfilled with the same folding as the app, tested), `notes`; indexes `(shop_id, name_search)`, `(shop_id, last_activity_at)`.
- `qr_tokens` + `consumed_at`.
- New table `product_events`.
No change to ledger tables or their triggers.

### API changes
New: `PATCH /api/accounts/:id` · `GET /api/customers/similar` · `GET /api/transactions/:id/receipt` (`?format=txt`) · `GET|PATCH /api/me/preferences` · `POST /api/events` · `GET /api/health` · `POST /api/internal/notifications` (cron, secret) · `POST /api/webhooks/sms` (signed).
Changed: `POST /api/customers` (+ `notes`, `allowSimilar`, `SIMILAR_CUSTOMER`) · `GET /api/transactions` (+ `filter=reversals`, `status`, `account`, `from`, `to`; µs cursor) · `POST /api/qr/resolve` (single use, `QR_USED`, rate limit) · `POST /api/locale` (also sets the customer's SMS language) · payments accepted on restricted accounts · every successful write schedules notification processing after the response.
New error codes: `SIMILAR_CUSTOMER`, `QR_USED`. New permission: `customer.update` (manager, owner).

### Tests added
`tests/phase4/customers.test.ts` (13) · `notifications.test.ts` (14) · `qr-transactions.test.ts` (7) · `scenarios.test.ts` (8, the §55 scenarios through the HTTP handlers, including real OTP login) · `security.test.ts` (7) · `tests/perf/scale.test.ts` (4, `PERF=1`). Updated: `tests/integration/ledger.test.ts` (notification contract is now event → message).

### Definition of done (§56)
| Item | | Item | |
|---|---|---|---|
| Dashboard real data | ✓ | Sync workflow | ✓ |
| Customer search | ✓ | Sync failures recoverable | ✓ (conflict review, retry, discard) |
| Customer creation | ✓ | Search / filtering / pagination | ✓ |
| Duplicate detection | ✓ | Mobile UX verified | ✓ (375 px, tap counts) |
| Customer profile | ✓ | Arabic RTL verified | ✓ |
| Add credit / payment | ✓ | French verified | ✓ |
| History / details | ✓ | Accessibility verified | partial (no real screen reader) |
| Receipts authoritative | ✓ | Permissions / tenant isolation | ✓ |
| QR workflow | ✓ (camera not exercised) | Security tests pass | ✓ |
| Customer dashboard / balance | ✓ | Financial invariants intact | ✓ |
| Notifications event-driven | ✓ | Build / TypeScript / tests | ✓ |
| Failures don't corrupt money | ✓ | No fake production data | ✓ (dev data only in local `.data/`) |
| Offline states clear | ✓ | No non-functional buttons | ✓ (share buttons all act; unsupported methods not shown) |

Note on the local development database: during the browser session, two operations on the test customer "فاطمة الزهراء" (K-PZA9X5QM +15,00 and correction C-W2K8BN6T of K-4C4CK2T7) were recorded while the agent was not driving the browser. They are in the local dev database only and were left as they are (the ledger is append-only).

---

## 7. Next phase (recommendation)

Phase 5 should be **production readiness before new features**, because two prerequisites are still open:

1. Run the concurrency and scale suites against a real PostgreSQL (CI service container): concurrent posting on one account, concurrent dispatch, the cursor tests.
2. Integrate the SMS provider (Q-02) behind `SmsProvider`, with its own delivery-receipt signature, and set `APP_URL`, `KREDI_CRON_SECRET`, `SMS_WEBHOOK_SECRET` in staging.
3. Screen-reader pass (TalkBack on a mid-range Android, VoiceOver) and a field test with 3–5 shopkeepers measuring the flow timings now recorded.
4. Correction grouping (D-09) and the remaining partials in §6.

Financing, scoring or marketplace work should wait until 1 and 2 are done.
