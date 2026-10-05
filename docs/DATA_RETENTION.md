# Data Retention & Privacy

This document defines the lifecycle of data within the KREDI platform to balance privacy obligations with the immutable nature of financial accounting.

## 1. Core Principle: Financial Immutability
Financial records (Ledger Transactions, Credits, Payments, Cash Sales) are **immutable**.
- They cannot be updated or deleted after they are posted.
- Mistakes must be corrected via balancing entries (Reversals).
- A merchant or customer request for "data deletion" under privacy laws **cannot** bypass financial retention laws.

## 2. Retention Periods

| Data Classification | Retention Period | Justification |
|---|---|---|
| **Financial Ledgers** | 10 Years | Tax and regulatory accounting requirements in Morocco. |
| **Audit Logs** | 3 Years | Security incident investigation and compliance evidence. |
| **Merchant Staff Data** | 7 Years post-offboarding | Employer/Employee accountability records. |
| **Customer Personal Data** | 5 Years post-inactivity | Customer relationship management; subject to earlier deletion if no active debt exists. |
| **System Telemetry / Traces** | 30 Days | Operational debugging and system health monitoring. |
| **Session & OTP Data** | 24 Hours | Transient authentication data. |

## 3. Privacy Deletion Requests (Right to Erasure)
If a customer exercises a right to erasure (e.g., under CNDP guidelines):
- If the customer has an active balance, the request is **denied** on the legal basis of contract performance.
- If the balance is zero, PII (name, phone) is obfuscated or tokenized, but the underlying financial ledger entries (e.g., `account_id`) are maintained to preserve the double-entry accounting integrity.

## 4. Archival and Backup
- Data that passes its primary operational window but has not yet met its retention limit is moved to cold storage (archived).
- Backups retain data only as long as required by the RPO/RTO parameters defined in Disaster Recovery documentation.
