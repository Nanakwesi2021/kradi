# KREDI MOROCCO — INCIDENT MANAGEMENT & FINANCIAL INVARIANT RULES (PHASE 9)

## 1. Incident Severity Classification

| Severity Level | Definition | Impact Scope | Example Scenario | Max MTTR |
| :--- | :--- | :--- | :--- | :--- |
| **SEV-1 (Critical)** | Core ledger compromise, security breach, total platform outage, data corruption. | All or majority of merchants/customers affected; financial integrity at risk. | Duplicate ledger postings detected, auth bypass, database unavailability. | **< 1 hour** |
| **SEV-2 (Major)** | Major functionality impaired with significant user impact; no data corruption. | Large cohort of users affected. | Offline sync endpoint returning 500 across all clients, SMS OTP provider failing completely. | **< 3 hours** |
| **SEV-3 (Moderate)**| Partial degradation or non-critical feature broken. Workaround exists. | Isolated group of merchants or single feature. | Receipt download PDF generation failing; WhatsApp fallback delayed. | **< 8 hours** |
| **SEV-4 (Minor)** | Minor cosmetic or non-blocking operational glitch. | Minimal or individual user impact. | Arabic localization string typo; minor CSS alignment issue on low-res screens. | **< 48 hours** |

---

## 2. Cardinal Financial Incident Rule (§21)

Whenever a balance mismatch, reconciliation anomaly, or ledger discrepancy is detected:

### STRICT PROHIBITIONS:
1. **NEVER manually edit balances** in the database (`UPDATE customer_accounts SET balance_minor = ...`).
2. **NEVER delete transactions** from `ledger_transactions` or `receipts`.
3. **NEVER modify posted transaction amounts**.
4. **NEVER silently patch database records** via raw SQL queries.
5. **NEVER hide or suppress discrepancies** in audit logs or reports.

### MANDATORY RECONCILIATION WORKFLOW:
1. **Freeze Operations**: If systemic, temporarily disable credit posting via feature flag (`credit_posting_enabled: false`) for the affected cohort or shop.
2. **Preserve Forensic Evidence**: Take point-in-time database snapshot and export raw transaction logs with cryptographic hashes.
3. **Trace Authoritative Ledger**: Recalculate account balance strictly from immutable `ledger_transactions` line items (`SUM(debit_minor) - SUM(credit_minor)`).
4. **Post Compensating Reversal**: Use the official, audited compensating reversal mechanism (`postReversal`) referencing the original `transaction_id` and signed by authorized admin.
5. **Log Dual-Audited Action**: Record `admin.financial_reconciliation` in `admin_audit_logs` with before/after state and authorization token.
6. **Publish Post-Mortem**: Document root cause, contributing factors, detection latency, and preventative countermeasures in an incident post-mortem within 48 hours.

---

## 3. Incident Commander & On-Call Rotation

- **Incident Commander (IC)**: Leads triage, coordinates communications, and makes final rollback/freeze decisions.
- **Ops Lead**: Diagnoses database, server, cache, or infrastructure bottlenecks.
- **Product & Communications Lead**: Manages pilot merchant notifications via SMS/direct calls to reassure merchants that balances are protected.
- **Incident Channel**: Dedicated Slack/Telegram emergency bridge (`#incident-room-p0`).

---

## 4. Post-Mortem & Remediation Standard

Every SEV-1 and SEV-2 incident requires a formal blameless post-mortem covering:
1. Incident Timeline (T0 detection, T1 triage, T2 mitigation, T3 full recovery).
2. Root Cause Analysis (5 Whys methodology).
3. Financial Ledger Verification (automated query proof of zero discrepancy).
4. Action Items & Owners (preventative lints, test cases, or schema constraints).
