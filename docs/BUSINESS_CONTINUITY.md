# Business Continuity Plan (BCP)

This document outlines how KREDI maintains essential business functions during and after a significant disruption.

## 1. Resilience Architecture
KREDI is designed with inherent architectural resilience:
- **Offline First**: The merchant client application uses `PGlite` to operate without internet connectivity. If the KREDI platform is unreachable, merchants can still record sales, issue credits, and accept payments.
- **Asynchronous Sync**: Once connectivity is restored, the client pushes its operations via the idempotent `/api/sync` endpoint, preventing data loss or duplication.

## 2. Recovery Objectives
- **Recovery Point Objective (RPO)**: The maximum acceptable data loss is **1 hour**. 
- **Recovery Time Objective (RTO)**: The maximum acceptable downtime for the core API services is **4 hours**.

## 3. Threat Scenarios & Mitigations

### 3.1 Cloud Provider Outage (PaaS/DB)
- **Scenario**: Vercel (frontend/API) or Neon (PostgreSQL) experiences a regional outage.
- **Impact**: Online sync and admin dashboards fail.
- **Mitigation**: Merchants continue operating offline. The SRE team evaluates if the outage exceeds the 4-hour RTO, at which point failover to a standby region or secondary provider is initiated.

### 3.2 SMS Gateway Failure
- **Scenario**: The primary SMS provider (e.g., Twilio/MessageBird) is down.
- **Impact**: New logins, admin step-ups, and customer notifications fail.
- **Mitigation**: The `getSmsProvider` interface is designed to support fallback providers. A secondary provider API must be configured in environment variables for instant fallback.

### 3.3 Catastrophic Data Corruption
- **Scenario**: A bad migration or malicious insider corrupts the database.
- **Mitigation**: Refer to the Disaster Recovery (DR) plan for Point-in-Time Recovery (PITR) procedures.

## 4. Communication Plan
- During a disruption, status updates are published to the KREDI Status Page.
- Merchant owners are notified via email if the disruption exceeds 1 hour.
- Platform support avoids sending in-app notifications that might drain merchant devices or cause offline sync loops.
