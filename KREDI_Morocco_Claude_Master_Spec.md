# KREDI Morocco
## Claude Master Product, UX, Architecture and Implementation Specification

Version: 1.0
Date: October 2026
Status: Engineering baseline
Target market: Morocco
Primary currency: MAD

---

# 1. Claude Agent Instructions

You are working on KREDI Morocco, a digital neighbourhood credit ledger for Moroccan hanout and small local shops.

Your job is to implement the product according to this specification without inventing new priorities or changing core financial rules without documenting the decision.

Before changing code:

1. Inspect the existing repository and understand the current architecture.
2. Read all project documentation in `/docs`, `README.md`, `roadmap.md`, `architecture.md`, `decisions.md`, and `changelog.md` when available.
3. Identify existing functionality before creating replacements.
4. Preserve working functionality unless the requested change requires modification.
5. Do not create duplicate components, routes, database tables, services, or business logic.
6. Do not use mock financial data in production flows.
7. Do not expose secrets, service credentials, internal IDs, or privileged data to clients.
8. Do not modify posted financial transactions destructively.
9. Do not bypass authentication, authorization, tenant isolation, validation, audit logging, or idempotency.
10. Keep the application production-ready after every phase.

For every implementation phase:

1. Inspect.
2. Plan.
3. Implement.
4. Test.
5. Audit.
6. Fix.
7. Document.
8. Report exact evidence of completion.

Do not mark a task complete because a UI exists. A feature is complete only when the frontend, API, database, business logic, validation, error handling, authorization, persistence, synchronization, and relevant tests work together.

---

# 2. Product Overview

KREDI Morocco digitises the informal neighbourhood credit process used between trusted customers and local shops.

A merchant records a customer's credit purchase instead of writing the transaction in a paper notebook. The customer receives a digital record and sees the current amount owed. When the customer pays, the repayment is recorded against the ledger and the balance updates automatically.

The product must feel simpler than accounting software. The primary objective is to replace the paper notebook without forcing shopkeepers to change how they work.

Core principle:

> Replace the notebook without changing the merchant's basic workflow.

---

# 3. Primary Users

## 3.1 Merchant

The shop owner manages:

- Shop profile
- Customers
- Credit accounts
- Sales
- Repayments
- Credit limits
- Staff
- Notifications
- Reports
- Audit history

## 3.2 Merchant Staff

Staff members perform authorised shop operations according to their assigned role.

## 3.3 Customer

Customers:

- View their balance
- View transaction history
- Receive transaction notifications
- Receive payment reminders
- Make supported digital repayments
- Raise transaction disputes

## 3.4 Platform Administrator

Platform administrators manage:

- Merchant accounts
- Platform configuration
- System health
- Support cases
- Audit investigations
- Provider integrations
- Operational monitoring

Platform administrators must not receive unrestricted access to customer financial information unless the role and business requirement explicitly require it.

---

# 4. MVP Goal

The MVP must replace the merchant's paper credit notebook.

A merchant must be able to:

1. Register.
2. Create a shop.
3. Create a customer.
4. Set a credit limit.
5. Add a credit transaction.
6. View the customer's balance.
7. Record repayment.
8. View transaction history.
9. See total outstanding credit.
10. Operate during temporary connectivity loss.
11. Reconnect and synchronise safely.
12. Maintain an audit trail.

A customer must be able to:

1. Access their account.
2. View current balance.
3. View transaction history.
4. Receive transaction notifications.
5. View payment options.
6. Record or complete repayment where supported.

---

# 5. MVP Scope

## Included

- Merchant onboarding
- Customer onboarding
- Phone authentication
- OTP verification
- Shop management
- Customer accounts
- Credit ledger
- Repayments
- Credit limits
- Merchant dashboard
- Customer dashboard
- QR customer identification
- Offline-first transaction queue
- Synchronisation
- Notifications
- Audit logging
- Role-based permissions
- Arabic RTL support
- French support
- MAD currency support
- Automated tests
- Production build validation

## Excluded from MVP

- Consumer lending
- Public credit scoring
- Cross-merchant debt aggregation
- Merchant financing
- Supplier marketplace
- Full accounting suite
- Full inventory management
- Automated debt collection escalation
- Public customer reputation scoring
- Complex marketplace functionality

Do not implement excluded features unless the roadmap is explicitly changed.

---

# 6. Product Principles

1. Speed
2. Simplicity
3. Financial accuracy
4. Auditability
5. Privacy
6. Offline resilience
7. Merchant control
8. Customer transparency
9. Tenant isolation
10. Mobile-first usability

A normal credit transaction should require only a few actions.

Target flow:

New Sale → Credit → Customer → Amount → Confirm

---

# 7. Merchant User Journey

## 7.1 Registration

1. Merchant opens the application.
2. Merchant enters phone number.
3. System sends OTP.
4. Merchant enters OTP.
5. System verifies OTP.
6. Merchant creates shop profile.
7. Merchant selects language.
8. Merchant configures default credit settings.
9. System creates merchant tenant.
10. Merchant reaches dashboard.

## 7.2 Create Customer

1. Merchant selects Customers.
2. Merchant selects Add Customer.
3. Merchant enters customer name.
4. Merchant enters phone number.
5. Merchant optionally sets credit limit.
6. System creates customer relationship.
7. Customer receives account notification where configured.

## 7.3 Add Credit

1. Merchant selects New Sale.
2. Merchant selects Credit.
3. Merchant selects customer.
4. Merchant enters amount.
5. Merchant optionally enters items.
6. System checks account status.
7. System checks credit limit.
8. Merchant confirms.
9. Server posts transaction.
10. Balance updates.
11. Audit event is recorded.
12. Notification event is created.

## 7.4 Record Repayment

1. Merchant opens customer account.
2. Merchant selects Record Payment.
3. Merchant enters amount.
4. System validates amount.
5. Merchant confirms.
6. Server posts repayment.
7. Balance decreases.
8. Audit event is recorded.
9. Receipt/notification event is created.

---

# 8. Customer Journey

## Customer dashboard

Display:

- Current balance
- Credit limit
- Available credit
- Recent transactions
- Last payment
- Payment action
- Shop identity

Example:

Current balance: 148 MAD

Credit limit: 500 MAD

Available credit: 352 MAD

## Customer transaction history

Each transaction should show:

- Date
- Description
- Amount
- Transaction type
- Balance after transaction
- Status

Never show a balance derived from untrusted client-side calculations.

---

# 9. UI/UX Requirements

## 9.1 Merchant interface

The merchant interface must prioritise:

- Large touch targets
- Minimal typing
- Fast transaction entry
- Clear MAD amounts
- Strong confirmation states
- Visible offline status
- Clear balance status
- Simple navigation

Primary navigation:

- Home
- Customers
- New Sale
- Credit
- Payments
- Reports
- Settings

## 9.2 Customer interface

Primary navigation:

- Home
- Balance
- Transactions
- Pay
- Profile

## 9.3 Language

Support:

- Arabic
- Moroccan Darija-friendly copy
- French

Arabic must support proper RTL layout.

Do not implement Arabic by simply reversing text. Layout, alignment, icons, forms and navigation must support RTL properly.

---

# 10. Dashboard Requirements

## Merchant dashboard

Show:

- Sales today
- Credit issued today
- Payments collected today
- Outstanding credit
- Number of customers owing
- Overdue accounts
- Recent transactions
- Quick action for New Sale

Example:

Sales today: 2,450 MAD

Credit issued: 200 MAD

Collected: 400 MAD

Outstanding: 4,850 MAD

Customers owing: 18

## Customer dashboard

Show:

- Current balance
- Credit limit
- Available credit
- Recent purchases
- Recent payments
- Pay button

---

# 11. Financial Ledger Rules

These rules are mandatory.

## 11.1 Immutable transactions

Posted financial transactions must never be edited directly.

If a transaction is wrong:

1. Create reversal.
2. Record correction reason.
3. Create replacement transaction if required.
4. Record audit event.
5. Preserve the original transaction.

## 11.2 Balance calculation

Conceptually:

Current Balance = Posted Credit Charges - Posted Repayments + Approved Adjustments

The exact implementation must use authoritative server-side ledger records.

## 11.3 Money storage

Store monetary values as integer minor units where appropriate.

Do not use floating point arithmetic for financial calculations.

Every monetary record must include currency.

MVP currency:

MAD

## 11.4 Transaction status

Use explicit statuses such as:

- pending
- posted
- reversed
- failed
- cancelled

Do not treat failed transactions as posted transactions.

---

# 12. Credit Limit Rules

Each customer account may have a merchant-defined credit limit.

Example:

Credit limit: 500 MAD

Current balance: 350 MAD

Available credit: 150 MAD

If a proposed credit sale is 200 MAD:

The system must reject or require an authorised override according to merchant policy.

The customer must never be able to increase their own credit limit.

Only authorised merchant users or approved system workflows may change credit limits.

Credit limit changes must be auditable.

---

# 13. Database Model

Core entities:

## users

- id
- phone
- name
- locale
- status
- created_at
- updated_at

## merchants

- id
- owner_user_id
- business_name
- status
- created_at
- updated_at

## shops

- id
- merchant_id
- name
- address_area
- currency
- timezone
- status

## staff_members

- id
- shop_id
- user_id
- role
- status

## customers

- id
- phone
- name
- locale
- status
- created_at
- updated_at

## customer_accounts

- id
- shop_id
- customer_id
- credit_limit
- current_balance
- status
- created_at
- updated_at

## ledger_transactions

- id
- account_id
- type
- amount
- currency
- status
- reference
- occurred_at
- created_by
- client_operation_id

## ledger_lines

- id
- transaction_id
- account_id
- direction
- amount

## payments

- id
- account_id
- provider
- provider_reference
- amount
- status
- paid_at

## payment_attempts

- id
- payment_id
- idempotency_key
- status
- raw_reference

## notifications

- id
- user_id
- channel
- template
- status
- provider_reference
- sent_at

## notification_preferences

- id
- user_id
- sms_enabled
- whatsapp_enabled

## credit_limits

- id
- account_id
- limit_amount
- effective_from
- effective_to

## disputes

- id
- account_id
- transaction_id
- opened_by
- reason
- status
- resolution

## audit_logs

- id
- tenant_id
- actor_user_id
- action
- entity_type
- entity_id
- before_json
- after_json
- created_at

## sync_operations

- id
- user_id
- client_operation_id
- operation_type
- payload_hash
- status
- processed_at

## device_sessions

- id
- user_id
- device_id
- last_seen_at
- revoked_at

## notification_jobs

- id
- notification_id
- attempts
- next_attempt_at
- status

---

# 14. Multi-Tenant Architecture

Every merchant must operate inside an isolated tenant boundary.

A merchant must only access:

- Their shops
- Their staff
- Their customers
- Their customer accounts
- Their transactions
- Their reports
- Their audit records where authorised

Never rely on frontend filtering for tenant isolation.

The server must enforce tenant access.

Every protected database query must apply the appropriate tenant and role constraints.

---

# 15. Recommended Technical Stack

Frontend:

- Next.js
- TypeScript
- Tailwind CSS
- Accessible component library
- PWA/offline support

Backend:

- TypeScript
- Next.js server routes or dedicated API service
- Domain-service architecture

Database:

- PostgreSQL

ORM:

- Prisma or Drizzle

Authentication:

- Phone OTP provider

Messaging:

- SMS provider
- WhatsApp provider

Payments:

- Morocco-compatible licensed payment provider selected after commercial, API and compliance review

Monitoring:

- Error tracking
- Structured logs
- Uptime monitoring

---

# 16. Recommended Repository Structure

```text
src/
  app/
  components/
  lib/
  server/
    api/
    auth/
    audit/
    db/
    domain/
  integrations/
    payments/
    messaging/
  workers/

tests/
  unit/
  integration/
  e2e/

docs/

public/
```

Business rules belong in domain services.

Do not place financial logic directly inside UI components.

---

# 17. API Contract

Recommended endpoints:

```text
POST /api/auth/request-otp
POST /api/auth/verify-otp

POST /api/shops
GET  /api/shops/:shopId/dashboard

POST /api/customers
GET  /api/customers/:customerId/account

POST /api/accounts/:accountId/credit
POST /api/accounts/:accountId/payment

GET  /api/accounts/:accountId/ledger

POST /api/accounts/:accountId/disputes

POST /api/sync

POST /api/payments/webhooks/:provider

GET /api/reports/credit
```

Every protected endpoint requires:

1. Authentication.
2. Tenant authorization.
3. Role authorization where required.
4. Input validation.
5. Business-rule validation.
6. Audit logging where appropriate.
7. Idempotency where the operation affects money.

---

# 18. Offline-First Requirements

Offline support is mandatory for the merchant core workflow.

When offline:

1. Merchant creates a transaction.
2. Client generates a unique operation ID.
3. Transaction enters local queue.
4. UI displays pending status.
5. When connectivity returns, client submits operation.
6. Server checks operation ID.
7. If already processed, server returns the existing result.
8. If not processed, server executes the transaction.
9. Server stores operation ID.
10. Client reconciles local state.

Never create duplicate financial transactions because of network retries.

Offline conflicts must be explicit.

The client must never invent a new authoritative balance.

---

# 19. QR Requirements

QR functionality should support:

- Customer identification
- Merchant identification
- Payment initiation where supported

QR payloads must not expose sensitive financial data.

Use signed or opaque identifiers where appropriate.

Do not encode:

- Customer balance
- Credit limit
- Private customer information
- Authentication secrets

---

# 20. Notification System

Notifications should be event-driven.

Examples:

Credit transaction:

"Votre achat de 28 MAD a été ajouté à votre compte. Votre solde actuel est de 148 MAD."

Payment:

"Votre paiement de 50 MAD a été enregistré. Votre solde actuel est de 98 MAD."

Reminder:

"Votre solde actuel auprès de votre commerce est de 98 MAD."

Notification failure must not roll back a successful financial transaction.

Use retries with exponential backoff.

Respect customer notification preferences.

---

# 21. Payment Architecture

Payment integration must use an adapter.

Concept:

```text
PaymentService
    |
    +-- ProviderAdapterA
    +-- ProviderAdapterB
    +-- ProviderAdapterC
```

The application should not depend directly on provider-specific code throughout the codebase.

Payment webhook processing must:

1. Verify provider signature.
2. Validate event structure.
3. Resolve payment reference.
4. Check idempotency.
5. Confirm amount and currency.
6. Post repayment once.
7. Record provider reference.
8. Record audit event.
9. Return successful acknowledgement.

---

# 22. Authentication and Authorization

Authentication:

- Phone number
- OTP
- Secure session
- Session expiration
- Session revocation

Security controls:

- OTP rate limiting
- Login attempt throttling
- Device/session management
- Secure cookies
- CSRF protection where applicable
- Server-side authorization
- Tenant isolation

Never trust:

- Client-supplied role
- Client-supplied merchant ID
- Client-supplied balance
- Client-supplied account ownership

---

# 23. Security Requirements

Protect against:

- Account takeover
- Broken access control
- Tenant data leakage
- IDOR
- Duplicate payments
- Duplicate offline transactions
- Replay attacks
- Injection
- XSS
- CSRF
- Secret exposure
- Privilege escalation
- Financial manipulation

Sensitive operations must generate audit events.

---

# 24. Audit Requirements

Audit events should capture:

- Actor
- Tenant
- Action
- Entity
- Entity ID
- Timestamp
- Before state where appropriate
- After state where appropriate
- Reason where required
- Request or operation ID where appropriate

Examples:

- Credit limit changed
- Credit transaction posted
- Payment recorded
- Transaction reversed
- Customer account disabled
- Staff role changed
- Session revoked

---

# 25. UI State Requirements

Every asynchronous operation should define:

- Loading
- Success
- Empty
- Error
- Offline
- Pending sync
- Permission denied

Do not leave buttons without feedback.

Prevent duplicate submission while a financial action is processing.

---

# 26. Error Handling

User-facing errors must be understandable.

Bad:

"500 Internal Server Error"

Better:

"Payment could not be recorded. Please check your connection and try again."

Internal logs should contain technical context.

Do not expose:

- Stack traces
- Database errors
- Provider secrets
- Internal SQL
- Infrastructure details

---

# 27. Testing Strategy

## Unit tests

Cover:

- Balance calculations
- Credit limit rules
- Transaction validation
- Permission rules
- Idempotency
- Reversal logic

## Integration tests

Cover:

- Database transaction posting
- Authentication
- Tenant isolation
- Payment webhook processing
- Notification events
- Offline sync

## End-to-end tests

Cover:

1. Merchant registration.
2. Customer creation.
3. Credit transaction.
4. Customer balance.
5. Repayment.
6. Correct final balance.
7. Offline transaction.
8. Reconnection.
9. Duplicate replay.
10. Unauthorized access.

---

# 28. Definition of Done

A feature is not complete until:

- UI exists.
- API exists.
- Database persistence exists.
- Business rules work.
- Authentication works.
- Authorization works.
- Error handling works.
- Loading states work.
- Empty states work.
- Offline state works where relevant.
- Audit logging works where relevant.
- Tests exist.
- Build passes.
- Type checking passes.
- Linting passes.
- No duplicate implementation exists.
- Documentation is updated.

---

# 29. Implementation Roadmap

## Phase 0: Foundation

Build:

- Repository structure
- Environment management
- CI
- Database
- Migration system
- Authentication foundation
- Coding standards

Definition of done:

Local application starts, database migration works, type checks pass, tests execute and production build succeeds.

## Phase 1: Merchant and Customer

Build:

- Merchant
- Shop
- Staff
- Customer
- Customer account
- OTP
- Roles

Definition of done:

A verified merchant creates a shop and customer.

## Phase 2: Credit Ledger

Build:

- Credit sale
- Repayment
- Balance
- Transaction history
- Credit limits
- Reversal flow
- Audit logs

Definition of done:

Complete credit lifecycle passes automated tests.

## Phase 3: Offline Sync

Build:

- Local queue
- Operation IDs
- Sync endpoint
- Retry logic
- Duplicate prevention
- Reconciliation

Definition of done:

Offline transaction syncs once without duplication.

## Phase 4: QR and Notifications

Build:

- Customer QR
- Merchant QR
- Notification events
- SMS/WhatsApp adapter
- Notification preferences

Definition of done:

Customer receives transaction confirmation and QR identifies the correct account.

## Phase 5: Payments

Build:

- Payment adapter
- Payment initiation
- Provider callback
- Signature verification
- Idempotency
- Reconciliation

Definition of done:

Successful payment reduces balance exactly once.

## Phase 6: Reporting

Build:

- Credit dashboard
- Collection metrics
- Customer ageing
- Transaction reports
- Export

Definition of done:

Merchant receives reliable operational reporting.

## Phase 7: Production Readiness

Build:

- Security audit
- Dependency audit
- Rate limiting
- Backup verification
- Restore test
- Monitoring
- Incident runbook
- Performance tests

Definition of done:

Production readiness checklist passes.

## Phase 8: Pilot

Build:

- Merchant onboarding process
- Support workflow
- Analytics
- Feedback system
- Pilot reporting

Definition of done:

Pilot merchants operate without returning to paper credit records for normal transactions.

---

# 30. Roadmap Rules

1. Finish Now before Next.
2. Do not skip acceptance criteria.
3. Do not introduce Later features during MVP unless explicitly approved.
4. Update changelog after meaningful implementation.
5. Record architecture changes in decisions.md.
6. Update README when setup changes.
7. Keep documentation synchronized with implementation.
8. Never mark work complete without evidence.

---

# 31. Changelog Rules

Every user-visible change should be recorded.

Use:

```text
## Unreleased

### Added

### Changed

### Fixed

### Removed
```

At release time, move completed entries into a versioned section.

---

# 32. Technical Decision Rules

Before reversing an accepted technical decision:

1. Identify the existing decision.
2. Explain why the current decision no longer fits.
3. List alternatives.
4. Compare tradeoffs.
5. Select the new approach.
6. Record the decision in decisions.md.
7. Update architecture.md.
8. Update affected implementation documentation.

Do not silently reverse architecture decisions.

---

# 33. Performance Requirements

Merchant actions should feel immediate.

Target:

- Local UI interaction: near-instant feedback
- API operations: target sub-second response under normal conditions
- Dashboard queries: indexed and paginated
- Ledger queries: paginated
- Reports: aggregated efficiently
- Notification delivery: asynchronous
- Payment callbacks: fast acknowledgement after validation

Do not load an entire customer ledger when only the latest 20 transactions are needed.

---

# 34. Data Privacy

Collect only information required for:

- Authentication
- Merchant operations
- Customer ledger
- Payment processing
- Notifications
- Compliance

Do not expose customer information between unrelated merchants.

Do not create public customer rankings.

Do not share customer balances without authorised access.

---

# 35. Production Environment Rules

Separate:

- Development
- Staging
- Production

Never use production payment credentials locally.

Never use production customer data in development.

Production secrets must come from secure environment configuration.

Database migrations must be reviewed before production execution.

Backups must be tested through restore exercises.

---

# 36. AI Agent Development Rules

When modifying the project:

1. Search before creating.
2. Reuse before duplicating.
3. Follow existing conventions.
4. Keep changes scoped.
5. Do not rewrite unrelated code.
6. Do not remove functionality without explicit approval.
7. Validate every financial flow.
8. Test failure paths.
9. Test unauthorized paths.
10. Test duplicate requests.
11. Test offline recovery.
12. Update documentation after architecture changes.

If existing code conflicts with this specification:

- Inspect the implementation.
- Identify the conflict.
- Preserve working behaviour where possible.
- Fix the conflict safely.
- Document the decision.

Never blindly replace an existing system.

---

# 37. Required Audit Evidence

For every completed phase, provide:

## Build

- Production build result
- TypeScript result
- Lint result

## Tests

- Unit test result
- Integration test result
- E2E result where applicable

## Security

- Authentication checks
- Authorization checks
- Tenant isolation checks
- Input validation
- Secret exposure check
- Dependency vulnerability check

## Data integrity

- Balance test
- Duplicate transaction test
- Duplicate payment test
- Reversal test
- Offline sync test

## UX

- Loading state
- Empty state
- Error state
- Offline state
- Mobile layout
- Arabic RTL layout
- French localisation

Never report "complete" without evidence for applicable categories.

---

# 38. Final MVP Acceptance Checklist

- [ ] Merchant registration works.
- [ ] OTP verification works.
- [ ] Shop creation works.
- [ ] Customer creation works.
- [ ] Credit limit works.
- [ ] Credit transaction works.
- [ ] Repayment works.
- [ ] Balance is authoritative.
- [ ] Ledger is immutable.
- [ ] Reversal flow works.
- [ ] Audit logs work.
- [ ] Tenant isolation works.
- [ ] Role permissions work.
- [ ] Offline transaction queue works.
- [ ] Sync idempotency works.
- [ ] QR customer identification works.
- [ ] Notification event flow works.
- [ ] Payment adapter is isolated.
- [ ] Payment webhook idempotency works.
- [ ] Arabic RTL works.
- [ ] French works.
- [ ] Mobile UI works.
- [ ] Error states work.
- [ ] Production build passes.
- [ ] Type checks pass.
- [ ] Tests pass.
- [ ] Security audit passes.
- [ ] Documentation is synchronized.

---

# 39. Open Product Decisions

The following decisions require explicit confirmation before production:

1. First Morocco-compatible payment provider.
2. First SMS/WhatsApp provider.
3. Merchant identity requirements.
4. Customer identity requirements.
5. Pilot city.
6. Pilot merchant segment.
7. Offline operation scope.
8. Data retention period.
9. Payment settlement model.
10. Commercial pricing.

Do not invent answers to these questions.

---

# 40. First Engineering Instruction

Start by auditing the existing repository.

Do not immediately write new code.

Return an implementation audit containing:

1. Existing stack.
2. Existing routes.
3. Existing components.
4. Existing database schema.
5. Existing authentication.
6. Existing payment integrations.
7. Existing notification integrations.
8. Existing user roles.
9. Existing merchant flows.
10. Existing customer flows.
11. Existing tests.
12. Existing security controls.
13. Existing offline capabilities.
14. Existing documentation.
15. Gaps against this specification.
16. Duplicate or conflicting implementations.
17. Critical risks.
18. Recommended implementation order.

After the audit, implement only Phase 0 unless explicitly instructed to proceed further.

The first goal is a clean, verified foundation.

Do not fabricate audit findings. Use evidence from the repository.
