# KREDI MOROCCO — ROLLBACK PLAN & ABORT PROCEDURES (PHASE 9)

## 1. Explicit Rollback & Abort Criteria (§32)

An immediate operational rollback or feature freeze is mandatory if ANY of the following conditions occur during the controlled pilot or production deployment:

1. **Financial Discrepancy**: Detection of any discrepancy between `customer_accounts.balance_minor` and the double-entry sum in `ledger_transactions`.
2. **Duplicate Transactions**: Occurrence of double-posting due to idempotency key failure or sync retry malfunction.
3. **Cross-Tenant Leakage**: Any incidence of a merchant or customer observing or accessing data belonging to another tenant.
4. **Authentication / Authorization Bypass**: Inability of middleware to reject unauthenticated requests or privilege escalation attempts.
5. **Offline Data Loss**: Unsynced mutations dropped or discarded without conflict resolution logs.
6. **Critical Error Spike**: API 5xx error rate exceeding 1.0% over a 15-minute rolling window.
7. **Database Contention**: Database connection pool exhaustion or transaction lock timeouts exceeding 5 seconds.

---

## 2. Emergency Operational Abort Actions

When abort criteria are met, the Incident Commander executes actions based on severity:

### Level 1: Feature Flag Kill-Switch (Zero Downtime)
If an isolated subsystem (e.g. WhatsApp notifications, digital payment gateway, or new QR flow) is unstable:
- Disable feature flag instantly via Admin Flag API (`PUT /api/admin/feature-flags`):
  - `whatsapp_notifications: false` (falls back instantly to SMS)
  - `digital_payments_enabled: false` (restricts transactions to cash ledger recording)
- Changes propagate within 30 seconds without application redeployment.

### Level 2: Controlled Merchant / Cohort Freeze
If a specific cohort experiences sync corruption:
- Update cohort status via Admin Cohorts API (`PUT /api/admin/cohorts/[id]`):
  - Set `status: "PAUSED"`.
- Paused merchants receive polite maintenance banner; financial ledger remains immutable.

### Level 3: Application Code Rollback
If a newly deployed application release introduces a severe regression:
1. Trigger Vercel / container deployment rollback to the previous immutable release hash:
   ```bash
   vercel rollback [deployment-url-or-id]
   ```
2. Verify previous application build boots cleanly and serves `/api/health`.

### Level 4: Database Schema & Migration Reversal
All Phase 9 migrations are strictly forward-compatible and reversible:
- The Phase 9 schema addition (`drizzle/0010_phase9_pilot.sql`) adds independent tables (`pilot_cohorts`, `pilot_cohort_memberships`, `pilot_feedback`) without altering existing ledger or core auth tables.
- Rollback SQL:
  ```sql
  DROP TABLE IF EXISTS pilot_feedback CASCADE;
  DROP TABLE IF EXISTS pilot_cohort_memberships CASCADE;
  DROP TABLE IF EXISTS pilot_cohorts CASCADE;
  DROP TYPE IF EXISTS cohort_status;
  ```

---

## 3. Post-Rollback Validation Procedure

Following any rollback execution:
1. Run automated Data Quality Audit: `GET /api/admin/analytics/data-quality`.
2. Verify all 6 ledger invariants report `passed: true`.
3. Check application logs for error rate normalization (< 0.1%).
4. Dispatch reassuring status notification to pilot merchants.
5. Initiate formal blameless post-mortem within 24 hours.
