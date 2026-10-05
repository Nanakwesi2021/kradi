# KREDI Morocco: Phase 2 report

4 October 2026 · Production UI implementation and application foundation

Verification labels used below:
- **T**: verified by an automated test in this repo
- **B**: verified by hand in the browser (dev server, 375px mobile, FR and AR)
- **I**: implemented, not independently verified

---

## 1. Implementation summary

The approved Phase 1 UX is now a working Next.js application. Merchants sign in by phone and OTP, create a shop, add customers, record credit and cash repayments with limit checks, and correct mistakes through immutable reversals. These flows also work when the network drops: operations queue on the phone and sync once. Customers sign in with their own phone and see the same ledger lines, their balance and limit, a QR code, and a pay screen. They can also flag a line.

All figures come from PostgreSQL. Balances are kept consistent with the ledger by the database itself, every money operation is idempotent, and tenant isolation and roles are enforced server-side and covered by tests.

Some parts are deliberately not built:
- **SMS / WhatsApp delivery and online payment:** each sits behind an explicit boundary, and nothing claims to be sent or paid.
- **Cold-start offline:** opening the app with no network needs a service worker, deferred to Phase 3.
- **Tablet and desktop layouts:** they run as a centred mobile column for now.

## 2. Repository audit findings (before Phase 2)

| Item | Finding |
|---|---|
| Code, framework, routes, components, state, forms, validation, i18n, RTL, tests, env, deployment, error handling, security, schema, sessions | **None existed.** The repo held only the master spec and Phase 1 design docs (`docs/design/`). |
| TODO/FIXME/mock/dummy/placeholder/hardcoded/console.log/fake data/simulated API/auth bypass | None (no code). Re-scanned after Phase 2: 0 `console.log`, no secrets, no auth bypass. |
| Environment constraints found | Sandbox blocks the local Postgres server (shared memory) and port binding; npm cache needed a temp dir. This is why PGlite is used for dev/tests (ADR-002). |

Reusable: Phase 1 tokens and screen specs. Replaced: nothing (greenfield).

## 3. Architecture

```
Pages (Server Components) ─┐                    ┌─ Client components (features/*)
                           ├─ server/page.ts     │   └─ client/api.ts ─▶ /api/* route handlers
                           │   (actor, merchant) │                        └─ server/api/handler.ts
                           ▼                     ▼                            (CSRF, session, schema, error codes)
                    server/domain/* (customers, ledger, shops, dashboard, qr, portal, sync, audit, notifications)
                           ▼  permission checks (server/auth/permissions.ts) + tenant scope on every query
                    server/db (Drizzle schema, PGlite | node-postgres)  ─▶  PostgreSQL (+ triggers)
                    integrations/* (SMS, payments): provider boundaries
```

No business logic sits in components: balances, limits and permissions are computed only in `server/domain`. The client never sends or computes an authoritative balance. Decisions are in [decisions.md](decisions.md) (ADR-001 to ADR-010).

## 4. Database

Migrations: [`drizzle/0000_init.sql`](../drizzle/0000_init.sql), [`drizzle/0001_ledger_immutability.sql`](../drizzle/0001_ledger_immutability.sql). The schema is in [`src/server/db/schema.ts`](../src/server/db/schema.ts).

| Table | Purpose / ownership |
|---|---|
| users, otp_challenges, sessions, rate_limits | identity; OTP stored as HMAC; session token stored as SHA-256 |
| merchants → shops → staff_members | tenant tree; role per shop (owner/manager/staff) |
| customers (phone only) → customer_accounts (shop_id, name, limit, cached balance) | per-shop account; unique (shop, customer) = duplicate guard |
| ledger_transactions | shop_id, account_id, type, amount, signed effect, balance_after, currency=MAD, status, reference, actor, source, client_operation_id (unique per shop), reverses_transaction_id (unique) |
| cash_sales | shop_id, amount, op id; never touches accounts |
| payments | digital payment state machine (pending/succeeded/failed/reversed), unused until a provider exists |
| idempotency_keys | reserved for generic idempotency (ledger uses its own unique index) |
| qr_tokens | hashed opaque token, account, shop, expiry |
| notifications | outbox (queued/sent/failed/skipped), created in the business transaction |
| disputes, audit_logs, dev_outbox | as named; audit is append-only |

Constraints: amount > 0; effect sign must match type; currency = MAD; limit ≥ 0. Triggers reject UPDATE/DELETE on ledger and audit, and reject a commit where the cached balance ≠ ledger sum.

## 5. Authentication

| Item | Implementation | Status |
|---|---|---|
| Registration/login | Phone (+212 6/7, normalised to E.164) → 6-digit OTP, 5-minute TTL, 5 attempts, single use | T, B |
| Rate limits | 3 OTP/10 min and 10/day per phone | T |
| Session | 32-byte random token; SHA-256 stored; HttpOnly, SameSite=Lax, Secure in production; 30-day expiry | T, B |
| Logout / revocation | Server-side `revoked_at` | T, B |
| Session expired | API → `SESSION_EXPIRED`; pages → `/session-expired`; queued offline ops are kept | T (API), I (page) |
| Account recovery | Same phone + OTP on a new device (the account is the phone) | I |
| SMS delivery | **Dev outbox only.** Production refuses to send (no provider): see blockers | T |

## 6. Authorization

The roles in the brief map as follows:
- **MERCHANT_OWNER, SHOP_MANAGER, STAFF:** shop-scoped staff roles.
- **CUSTOMER:** a verified phone that matches a customer.
- **PLATFORM_ADMIN:** a user flag with no shop access granted.

Every domain call checks identity, role permission, tenant and resource ownership. Pages and the API share the same checks.

| Permission | Owner | Manager | Staff |
|---|---|---|---|
| sale, credit, payment, customer create/read, reminder, QR scan | ✓ | ✓ | ✓ |
| over-limit override, limit change, reversal, totals, reports | ✓ | ✓ | ✗ |
| staff management, shop settings | ✓ | ✗ | ✗ |

Denials return 403 `FORBIDDEN` and write an `authz.denied` audit row (T). A cross-tenant id returns 404 (T).

## 7. Feature implementation

| Feature | Status |
|---|---|
| Onboarding (shop + owner) | T, B |
| Customer create + duplicate detection (any phone format) | T, B |
| Customer profile, limit change, reminder (queued) | B (profile), T (limit), I (reminder UI) |
| Credit: amount keypad (+, =, C, ⌫, centimes), notes, picker, confirm, over-limit, receipt | T, B |
| Cash sale | T (API), I (UI) |
| Cash repayment with presets, overpay block | T, B |
| Correction (reversal + replacement, owner/manager) | T, B |
| Carnet (filters, search, server pagination) | I (rendered in the dashboard flow; filters not clicked through) |
| Activity, reports (KPIs, 7-day chart, aging), team, credit rules, notifications | I |
| Offline queue, sync, conflict review | T (server replay), B (client queue → auto-sync) |
| Customer portal: balance, history, detail, dispute, QR, pay (in-shop) | T (scoping, dispute), B (home, QR, pay) |
| Digital payments | Boundary only; returns `PAYMENT_UNAVAILABLE` (T) |

## 8. UI implementation status and approved-UI changes

The UI follows the Phase 1 canvas: tokens, type, components, layout, RTL. Every change from the approved design is listed below.

| # | Old behaviour (design) | Why the change is required | New behaviour | UX impact |
|---|---|---|---|---|
| 1 | M14 tile "QR client" | Its purpose was never specified; a button with no defined action would be fake | Tiles: Rappel, Limite (owner/manager), Historique | Low |
| 2 | M10 staff: "Demander l'accord d'Ahmed" | No approval workflow exists yet | Explains that only the owner can exceed the limit; offers "Changer le montant" | Staff must ask in person |
| 3 | S03: "Demander à Ahmed" | Same | Explanation + Fermer | Same |
| 4 | C05–C08: card/mobile payment flow | No licensed provider selected (spec open decision 1) | Card/mobile shown as "Pas encore disponible"; "En boutique" shows instructions | Customers pay at the counter |
| 5 | S05 "Contacter le support" | No support channel configured | Button removed | Low |
| 6 | M11 "Choisir dans mes contacts" | Contact Picker API not implemented | Removed | Typing name + phone |
| 7 | M04 onboarding | The owner's name is needed for "Bonjour Ahmed" and the actor name on every line | Added "Votre prénom" field | One more field |
| 8 | M02 + M03 as two screens | Same visuals, one state machine | One route `/login` with two steps | None |
| 9 | Staff Home shows "On vous doit" | Role model says staff cannot see shop totals | Hidden for staff | Matches §4.3 |
| 10 | Header titles truncate | "Crédit de 28,00 MAD · pour qui ?" lost the question at 375px | Titles wrap to 2 lines | Better |
| 11 | D-09: one grouped "Correction" row | Not yet implemented | Shows the reversal row and the replacement row; original struck through with a "Corrigé" badge | More rows, same facts |
| 12 | Tablet rail / desktop sidebar (§15) | Deferred | Centred column (600px tablet, 720px desktop) | Usable, not optimised |
| 13 | AR copy "لـ {name}" | Tatweel before Latin names rendered badly | "ل{name}" plus bidi isolates | Better |

## 9–10. Localization and RTL

- Typed keys: `TKey` is derived from `fr.ts`, and `ar.ts` must match the same shape at compile time. There is also a runtime parity test (T).
- About 380 keys. No hard-coded copy in components, except the dev outbox (French only by design) and page `<title>` metadata (French only, known issue).
- `<html lang dir>` comes from the user preference or cookie. CSS uses logical properties, directional icons mirror, and money arrows do not.
- Amounts and phone numbers render in `<bdi dir="ltr">`, and interpolated values are isolated with FSI/PDI. Moroccan month names are used.
- Checked in the browser in AR: merchant Home, credit confirmation, receipt, history with correction, and the customer home, QR and pay screens (B).
- The Arabic copy still needs native review (Phase 1 open question Q-04).

## 11. Accessibility

What is in place (I unless marked):
- semantic landmarks and a skip link
- real `<button>` / `<a>` / `<input>` elements with labels
- inline field errors tied with `aria-describedby`, plus `aria-invalid`
- native `<dialog>` sheets: focus trap, Esc to close, focus returns to the opener, closing blocked while money is posting
- `role=status` / `aria-live` on amounts, toasts and success screens
- visible 3px focus ring
- touch targets of 48px or more (keypad keys 60px)
- `prefers-reduced-motion` honoured
- status never shown by colour alone: icon, sign, word and colour together
- physical keyboard drives the keypad on desktop
- the chart has an sr-only table

Contrast values come from Phase 1 (all text 4.5:1 or better).

**Not run:** axe or a screen-reader pass. Phase 3 should add them.

## 12. Offline readiness

| Element | Status |
|---|---|
| Connectivity detection (online/offline events + network failures) | B |
| Offline banner, pending badge, "Solde prévu" | B |
| IndexedDB queue keyed by operation id, survives reload | B |
| `/api/sync` batch replay, per-op applied/replayed/rejected | T |
| Automatic retry with exponential backoff (5 s → 5 min) | I (code), B (sync on reconnect) |
| Conflict review (rejected ops kept, owner override, discard) | T (server rejection), I (UI) |
| Never invents an authoritative balance | B |
| App shell offline on cold start (service worker) | **Not started** (Phase 3) |
| Offline customer search (local index) | **Not started** |

## 13. QR readiness

The customer token is opaque: 24 random bytes, only its hash is stored, and it lives 5 minutes. It resolves only in the owning shop; any other shop sees `QR_INVALID`, so there is no oracle (T). Expiry returns `QR_EXPIRED` (I), and both issue and resolve are audited.

The payload contains no balance, name or phone (T). The scanner uses `BarcodeDetector` with a fallback to name search (I; needs a real camera to verify). The merchant/shop QR and payment-initiation QR are not started.

## 14. Security findings

| Problem | Severity | Root cause | Impact | Fix | Status |
|---|---|---|---|---|---|
| Session cookie silently dropped | **P0** | `json()` spread a `Headers` object, losing `Set-Cookie` | Login impossible in a browser; tests passed because they ignored headers | Merge headers via `new Headers()`; regression test asserts `Set-Cookie` HttpOnly/SameSite | **Fixed** (T, B) |
| Failed DB init cached forever | P1 | Rejected promise memoised | One failure takes the app down until restart | Clear cache on failure; create `.data` dir | **Fixed** (B) |
| Offline banner reset to "online" | P1 | Sync effect re-ran `setOnline(navigator.onLine)` | Merchant not told they are offline | Mount-only effect + ref | **Fixed** (B) |
| Pending receipt briefly said "Tout est envoyé" | P1 | Rendered before IndexedDB loaded | False financial status for a moment | `loaded` flag + loading state | **Fixed** (B) |
| No production SMS provider | **P0 blocker for launch** | Spec open decision 2 | Nobody can log in in production | Integrate provider (Phase 4) | Open |
| No global API rate limiting (only OTP) | P2 | Not built | Abuse of search/reminders | Edge/API rate limiter; reminder limit per account/day | Open |
| No Content-Security-Policy header | P2 | Inline styles and the Google Fonts link need a tuned policy | XSS defence in depth missing (React escaping still applies) | Add CSP with nonces | Open |
| Concurrency on real Postgres pool not tested | P2 | Sandbox has no Postgres server | Row-lock behaviour only tested on single-connection PGlite | Run the suite against Postgres in CI | Open |
| Dev-dependency advisories (9: drizzle-kit/esbuild-kit, eslint-config-next/fast-glob) | P3 | Upstream | Dev tooling only; production deps: **0** | Update when upstream ships fixes | Open |

Covered by the controls above and the tests:
- **CSRF:** Origin/Referer must match Host on all non-GET API calls, plus SameSite cookies (T).
- **IDOR and tenant leakage:** shop scope on every query, 404 for foreign ids (T).
- **Injection:** parameterised queries only; LIKE wildcards escaped.
- **XSS:** React escaping; the only `dangerouslySetInnerHTML` is the server-generated QR SVG from an internal token.
- **Malformed input:** zod schemas; unknown fields stripped, so a client-sent balance is ignored (T).
- **Error leakage:** stable error codes; internals logged server-side with a request id and never returned (T).
- **Duplicate money operations:** idempotency (T).

## 15. Test results

```
npm test  →  Test Files 6 passed (6) · Tests 53 passed (53)
```

| Required critical test | Test |
|---|---|
| Merchant A cannot access Merchant B data | `tenancy-roles.test.ts` › tenant isolation (accounts, ledger, reversal, limits, search, dashboard, reports, QR) |
| Staff cannot perform owner-only actions | `tenancy-roles.test.ts` › roles; `auth-api.test.ts` › staff get FORBIDDEN from the reversal endpoint |
| Customer cannot modify their own balance | `auth-api.test.ts` › a customer cannot modify their own balance; client-supplied balances ignored |
| Duplicate credit does not create duplicate debt | `ledger.test.ts` › idempotency (sequential + 3 concurrent) |
| Duplicate payment does not create duplicate payment | `ledger.test.ts` › duplicate payment request |
| Reversal cannot silently alter history | `ledger.test.ts` › correction appends rows; DB rejects UPDATE/DELETE; cached balance must equal the ledger |

Also covered:
- money parsing and formatting
- phone normalisation
- keypad maths
- Moroccan dates and timezone
- i18n parity
- the permission matrix
- OTP flow, single use, attempts and rate limit
- logout, expired session, CSRF
- validation of malformed amounts
- duplicate customers
- offline sync replay and rejection

**Not automated:** UI interaction tests (no Playwright browsers in the sandbox), responsive checks and RTL checks. These were done by hand in the browser (§ evidence).

## 16. Build results

| Check | Command | Result |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | exit 0, no errors |
| Lint | `npx eslint .` | 0 errors, 0 warnings |
| Tests | `npx vitest run` | 53/53 passed |
| Production build | `npx next build` | exit 0, 59 routes, no warnings |
| Prod dependency audit | `npm audit --omit=dev` | 0 vulnerabilities |

## Required audit evidence

| Area | Test | Result |
|---|---|---|
| Authentication | OTP request → wrong code (attempts left 4) → right code → cookie set HttpOnly/SameSite → reuse refused; browser login as merchant and customer | Pass (T, B) |
| Authorization | Staff denied reversal/limit/staff/settings/custom-limit, with audit rows; manager can reverse, cannot manage staff | Pass (T) |
| Tenant isolation | Shop B gets 404 on every A resource; search/dashboard/reports/QR empty | Pass (T) |
| Customer creation | Created in the browser; duplicate refused for `0661982214` vs `+212 6 61 98 22 14` | Pass (B, T) |
| Credit transaction | 12 + 8,50 + 7,50 = 28,00 → confirm → receipt 0 → 28; double-tap produced 1 ledger row | Pass (B, T) |
| Payment | Overpay 50 blocked; 20 recorded (offline) → synced → balance 8,00 | Pass (B, T) |
| RTL | Arabic Home, sheet, receipt, history, customer home/QR/pay mirrored; amounts isolated | Pass (B) |
| Responsive | 320px: no horizontal overflow; 375px flows verified; ≥1024px not visually verified (pane too narrow) | Partial |
| Accessibility | Semantics, labels, dialogs, live regions, focus, touch targets implemented | Not tool-audited |
| Security | CSRF, IDOR, input validation, error leakage, immutability, prod deps 0 vulns | Pass (T); open items in §14 |

## 17. Known issues

- **Notifications:** customer SMS stay "queued" (no delivery worker or provider). The UI says "SMS prévu", never "envoyé".
- **Cold-start offline:** no service worker. Offline search is server-only.
- **Correction display:** not grouped into one row (D-09). The reversal and replacement show as two lines.
- **Desktop:** the tablet rail and desktop sidebar/table layouts are not built.
- **Page titles:** the browser tab title is French only.
- **Aging report:** measured from the last payment, an approximation.
- **Multi-shop:** one shop per person (P2).
- **Manual check pending:** Carnet filters, Activity, Reports, Team and Rules render real data but were not clicked through in the browser.
- **OTP SMS format:** the Arabic OTP SMS contains invisible isolate characters, and WebOTP origin-bound formatting is not configured.

## 18. Remaining blockers (production)

1. SMS/WhatsApp provider for OTP and receipts: without one, login is impossible.
2. Licensed payment provider for customer online payment.
3. Production Postgres provisioning, running migrations in CI, and the test suite against real Postgres.
4. Native review of the Arabic copy (Q-04).
5. Product answers: Q-05 (prepaid credit), Q-07 (offline scope), Q-12 (max transaction amount, currently 10 000 MAD per shop).

## 19. Recommended Phase 3

1. Service worker (app shell + offline route cache) and a local customer index for offline search.
2. Playwright E2E for the 8 Phase 1 flows (FR + AR), axe accessibility checks, viewport matrix (320–1440).
3. CI pipeline: lint, typecheck, unit/integration on real Postgres, build, `npm audit`.
4. CSP with nonces, a global API rate limiter, reminder throttling, device/session list with "sign out other devices".
5. Owner approval requests (over-limit and corrections by staff) to restore the M10/S03 designs.
6. Grouped correction row (D-09), tablet/desktop layouts, localised page titles.
7. Then Phase 4 (SMS/WhatsApp worker + provider) and Phase 5 (payments), per the master roadmap.

## 20. Exact files changed

All files are new. The repo previously had only the master spec and `docs/design/`. No existing file was modified apart from the new docs.

Configuration:
- `.claude/launch.json`
- `.env.example`
- `.gitignore`
- `drizzle.config.ts`
- `eslint.config.mjs`
- `next.config.ts`
- `package.json`
- `package-lock.json`
- `tsconfig.json`
- `vitest.config.ts`

Migrations:
- `drizzle/0000_init.sql`
- `drizzle/0001_ledger_immutability.sql`
- `drizzle/meta/*`

Docs:
- `README.md`
- `CHANGELOG.md`
- `docs/decisions.md`
- `docs/PHASE2_REPORT.md`

Server:
- `src/server/{errors,secret,page}.ts`
- `src/server/api/{handler,query}.ts`
- `src/server/auth/{context,permissions,service}.ts`
- `src/server/db/{client,schema}.ts`
- `src/server/domain/{audit,customers,dashboard,ledger,notifications,portal,qr,shops,sync}.ts`

Integrations:
- `src/integrations/sms/provider.ts`
- `src/integrations/payments/provider.ts`

Shared:
- `src/lib/{dates,errors,money,phone,validation}.ts`
- `src/i18n/{config,fr,ar,translate}.ts`
- `src/i18n/client.tsx`

Client:
- `src/client/api.ts`
- `src/client/offline/{queue.ts,SyncProvider.tsx}`

UI components:
- `src/components/ui/{Badge,Button,Fields,Forbidden,Header,Icon,LimitBar,Money,Rows,Sheet,States,Toast}.tsx`

Features:
- `src/features/auth/{LanguageButtons,LoginFlow}.tsx`
- `src/features/onboarding/OnboardingForm.tsx`
- `src/features/sale/{ConfirmCreditSheet,CustomerPicker,Keypad,QrScanner,SaleScreen}.tsx`
- `src/features/sale/{keypadState,types,useMoneySubmit}.ts`
- `src/features/customers/{CarnetList,LedgerList,NewCustomerForm,PaymentScreen,ProfileActions}.tsx`
- `src/features/offline/{PendingReceipt,SyncCenter}.tsx`
- `src/features/owner/{RulesForm,TeamActions}.tsx`
- `src/features/portal/{CustomerPay,DisputeButton,QrAutoRefresh}.tsx`
- `src/features/shell/{AccountControls,MerchantChrome}.tsx`

App root:
- `src/app/layout.tsx`
- `src/app/page.tsx`
- `src/app/error.tsx`
- `src/app/not-found.tsx`
- `src/app/globals.css`

Public and onboarding pages:
- `src/app/(public)/{welcome,login,session-expired,suspended}/page.tsx`
- `src/app/onboarding/page.tsx`

Merchant pages:
- `src/app/m/layout.tsx`
- `src/app/m/(tabs)/{layout,page}.tsx`
- `src/app/m/(tabs)/{carnet,activity,more,more/reports,more/team,more/rules}/page.tsx`
- `src/app/m/(flow)/layout.tsx`
- `src/app/m/(flow)/{sale,sale/customer,customers/new,customers/[id],customers/[id]/pay,customers/[id]/history,tx/[id],sales/[id],pending/[opId],scan,sync,notifications}/page.tsx`

Customer pages:
- `src/app/c/{layout,page}.tsx`
- `src/app/c/profile/page.tsx`
- `src/app/c/a/[id]/{page,history/page,pay/page,qr/page,tx/[txId]/page}.tsx`

Dev-only page:
- `src/app/dev/outbox/page.tsx`

API routes (25 route files, 27 handlers):
- `src/app/api/auth/{request-otp,verify-otp,logout}/route.ts`
- `src/app/api/locale/route.ts`
- `src/app/api/shops/route.ts`
- `src/app/api/shops/settings/route.ts`
- `src/app/api/customers/route.ts`
- `src/app/api/customers/recent/route.ts`
- `src/app/api/accounts/[id]/route.ts`
- `src/app/api/accounts/[id]/{credit,payment,limit,reminder,ledger}/route.ts`
- `src/app/api/transactions/[id]/reversal/route.ts`
- `src/app/api/sales/route.ts`
- `src/app/api/sync/route.ts`
- `src/app/api/qr/resolve/route.ts`
- `src/app/api/staff/route.ts`
- `src/app/api/staff/[id]/route.ts`
- `src/app/api/me/accounts/route.ts`
- `src/app/api/me/accounts/[id]/{qr,ledger}/route.ts`
- `src/app/api/me/accounts/[id]/transactions/[txId]/disputes/route.ts`
- `src/app/api/me/payments/route.ts`

Tests:
- `tests/helpers.ts`
- `tests/stubs/empty.ts`
- `tests/unit/{money-phone,i18n-permissions,keypad-dates}.test.ts`
- `tests/integration/{ledger,tenancy-roles,auth-api}.test.ts`

---

## Screen-by-screen audit

Notes:
- **Auth** = server check.
- **States:** L = loading (route-level transition or skeleton), E = empty, Err = error, S = success.
- **Tablet/desktop:** centred column for every screen; ≥1024px not visually verified.
- **Accessibility:** labels, focus and live regions are implemented on every screen; no automated audit was run.

| Screen | Route | Data / service | Auth | States | Mobile | RTL | Verified |
|---|---|---|---|---|---|---|---|
| M01 Welcome | `/welcome` | none | public | n/a | B | FR | B |
| M02/M03 Login | `/login` | auth/request-otp, verify-otp | public, rate-limited | Err inline, loading button | B | B (AR) | T, B |
| M04 Onboarding | `/onboarding` | shops.createShopForOwner | user | Err, loading | B | I | B |
| M05 Home | `/m` | dashboard.getMerchantDashboard | merchant; totals owner/manager | E (S01), Err (error.tsx) | B | B | B |
| M06 Sale keypad | `/m/sale` | none / customers.getAccount | merchant | over-max Err, disabled | B | I | B |
| M07 Picker | `/m/sale/customer` | recentAccounts, `/api/customers?q` | merchant | L skeleton, E + create, Err | B | B | B |
| M08/M10 Confirm / over limit | sheet | ledger.postCredit | credit.create; override owner/manager | busy, Err, offline → pending | B | B | T, B |
| M09/M16 Receipt | `/m/tx/[id]` | ledger.getTransactionReceipt | merchant, shop scope | 404 | B | B | B |
| Cash sale done | `/m/sales/[id]` | ledger.getCashSale | merchant | 404 | I | I | T (API) |
| M11/M12 New customer, duplicate | `/m/customers/new` | customers.createCustomer | customer.create; custom limit needs limit.change | Err fields, duplicate card | B | I | T, B |
| M13 Carnet | `/m/carnet` | searchAccounts, countByFilter | customer.read | E, no results + create, load more | I | I | I |
| M14 Profile | `/m/customers/[id]` | getAccount, listLedger | customer.read | 404, suspended banner | B | I | B |
| M15 Payment | `/m/customers/[id]/pay` | ledger.recordPayment | payment.record | overpay, busy, offline | B | I | T, B |
| M17/M18 History, correction | `/m/customers/[id]/history` | listLedger, reverseTransaction | tx.reverse (staff → S03 sheet) | E, load more, Err | B | B | T, B |
| M19 Activity | `/m/activity` | listLedger (shop) | merchant | E, load more | I | I | I |
| M20 More | `/m/more` | context | per-permission items | n/a | B | B | B |
| M21 Reports | `/m/more/reports` | getReports, getDailySeries | reports.read else Forbidden | n/a | I | I | T (domain) |
| M22 Team | `/m/more/team` | listStaff, addStaff, removeStaff | staff.manage | Err, confirm sheet | I | I | T (domain) |
| M23 Rules | `/m/more/rules` | updateShopSettings | shop.settings | revert on Err | I | I | T (domain) |
| M24/M24b Offline, pending | banner, `/m/pending/[id]` | IndexedDB queue | merchant | loading, all-sent | B | I | B |
| M25 Sync centre | `/m/sync` | queue + `/api/sync` | merchant | rejected review | B | I | T, B |
| M28 Scanner | `/m/scan` | `/api/qr/resolve` | qr.scan | unsupported, camera denied, invalid, expired | I | I | T (domain) |
| S06 Notifications | `/m/notifications` | outbox + disputes | merchant | E | I | I | I |
| C02 Customer home | `/c`, `/c/a/[id]` | portal.listMyAccounts | own phone only | E (no account), 404 | B | B | T, B |
| C03/C04 History, detail | `/c/a/[id]/history`, `/tx/[txId]` | portal.myLedger, myTransaction | own account | E, 404 | I | I | T |
| C11 Dispute | sheet | portal.openDispute | own account | Err, sent toast | I | I | T |
| C05 Pay | `/c/a/[id]/pay` | provider availability | own account | unavailable methods | B | B | B |
| C09 QR | `/c/a/[id]/qr` | qr.issueCustomerQr | own account | auto-refresh | B | B | T, B |
| S04 / S05 / 404 / error | `/session-expired`, `/suspended`, not-found, error.tsx | n/a | n/a | n/a | I | I | I |
