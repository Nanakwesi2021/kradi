# KREDI MOROCCO — PHASE 27: SERVICE INVENTORY & DEPENDENCY MAP

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_SERVICE_DEPENDENCY_MAP.md`  

---

## 1. Executive Summary & Criticality Tiers

This document details the complete service dependency topography of KREDI Morocco. Services are categorized into three criticality tiers:
- **Tier 1 (Mission-Critical):** Unavailability directly prevents merchant transactions, compromises financial ledger integrity, or locks users out. Recovery must be immediate ($\le 15\text{ minutes}$).
- **Tier 2 (Core Operational):** Degrades merchant workflows, background reporting, or asynchronous communications, but does not corrupt transactions. Recovery within $\le 60\text{ minutes}$.
- **Tier 3 (Supporting & Analytical):** Asynchronous analytics, catalog browsing, or developer integrations. Recovery within $\le 4\text{ hours}$.

---

## 2. Comprehensive Service Dependency Matrix

| Service | Criticality | Owner | Dependencies | Health Check | Failure Behavior | Recovery Procedure | Alert Destination | Data Sensitivity | Vendor Dependency |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Web App & Ingress** | Tier 1 | Frontend Lead | Node.js Runtime, Cloudflare Edge | `GET /api/health/live` | Browser connection drop; HTTP 502/503 | Rolling container restart; roll back image tag | PagerDuty (Sev-1) | Medium (Session cookies) | Cloudflare / PaaS |
| **API Layer** | Tier 1 | Backend Lead | Next.js Standalone, Database | `GET /api/health/ready` | HTTP 500 error responses returned to client | Inspect error logs; roll back deployment | PagerDuty (Sev-1) | High (Transaction bodies) | PaaS |
| **Managed PostgreSQL** | Tier 1 | Lead Database Architect | Cloud Provider VPC, Disk Volume | Active connection ping (`SELECT 1`) | All read/write API endpoints fail with 503 | Failover to multi-AZ standby or PITR restore | PagerDuty (Sev-1) | Critical (Ledger, KYC, PII) | AWS RDS / Managed Cloud |
| **Authentication & AuthZ** | Tier 1 | Security Lead | PostgreSQL, SMS Gateway | `/api/auth/request-otp` probe | Users cannot sign in; expired sessions locked | Verify database pool; inspect SMS provider | PagerDuty (Sev-1) | Critical (Auth tokens, Phone hashes) | Infobip (OTP SMS) |
| **Financial Ledger Engine** | Tier 1 | Financial Systems Lead | PostgreSQL (Serial transactions) | Scheduled integrity check (`runIntegrityChecks`) | Transaction posting fails; balances lock | Freeze affected account; run integrity scan | PagerDuty (Sev-1) | Critical (Double-entry balances) | None (Internal) |
| **Payment Gateway Adapter** | Tier 1 | Payments Lead | Payzone Morocco API, Database | Webhook verification & synthetic health query | Card payments cannot initiate; pending timeout | Trip circuit breaker; switch to cash-only banner | PagerDuty (Sev-1) | Critical (Payment references, tokens) | Payzone Morocco / Acquiring Bank |
| **SMS Gateway Adapter** | Tier 2 | Operations Lead | Infobip REST API, Outbox Queue | Provider balance & dispatch test | OTP messages delayed or failing; login blocked | Fail over to backup SMS channel; alert Infobip | Slack #alerts-p2 | High (Recipient phone, OTP) | Infobip Morocco |
| **Object Storage (R2)** | Tier 2 | Infrastructure Lead | Cloudflare R2 S3 API | Bucket list / presign probe | File uploads fail; receipts/logos missing | Verify AWS SigV4 credentials & Cloudflare status | Slack #alerts-p2 | High (KYC docs, receipts) | Cloudflare R2 |
| **Internal Jobs Scheduler** | Tier 2 | SRE / DevOps Lead | Cloudflare Cron Worker / HTTPS | `/api/internal/jobs/health` query | Background batch processing stops; backlog builds | Manually trigger job via curl with Bearer secret | Slack #alerts-p2 | Medium (Batch metadata) | Cloudflare Workers |
| **Offline Sync Protocol** | Tier 2 | Core Backend Lead | PostgreSQL, Sync Device state | Sync queue age query (`evaluateAlerts`) | Offline devices queue sales; risk stale inventory | Reconcile device queue; resolve conflict | Slack #alerts-p2 | High (Queued sales, amounts) | None (Internal) |
| **Outbound Webhooks Engine**| Tier 2 | Developer Platform Lead | Outbox queue, Partner endpoints | Delivery stats query (`deliveryStats`) | Partner notifications delayed; events dead-lettered | Inspect DLQ; trigger administrative replay | Slack #alerts-p2 | Medium (Whitelisted event JSON) | External Partner APIs |
| **Reconciliation Worker** | Tier 2 | Finance Ops Lead | PostgreSQL, Settlement files | Daily run status in `financial_reconciliation_runs` | Unmatched payments unflagged; bank delay | Manually execute reconciliation job | Slack #finance-ops | Critical (Settlement figures) | Payzone / Bank Statements |
| **Marketplace & Commerce** | Tier 2 | Product Lead | PostgreSQL, Storage Client | Catalog route query | Listings/orders unavailable; core credit intact | Check database query latency; restart worker | Slack #alerts-p2 | Medium (Catalog, Order items) | None (Internal) |
| **Audit Logging Engine** | Tier 2 | Compliance Lead | PostgreSQL (`audit_logs`) | Write audit probe | Security audits unrecorded; violates compliance | Check DB write capacity; reject un-audited admin ops | Slack #security-ops | High (Admin actions, Entity IDs) | None (Internal) |
| **Intelligence & Evaluation**| Tier 3 | Data Science Lead | In-memory evaluation models | Evaluation run status | Credit limits lack AI advice; falls back to manual | Retrain or reset heuristic fallback rules | Email / JIRA | Medium (Anonymized behavior) | None (Internal) |
| **DNS & Edge TLS** | Tier 1 | Infrastructure Lead | Cloudflare DNS, Registrar (.ma) | External synthetic HTTPS probe | Global site unreachable | Escalate to Cloudflare support; verify DNSSEC | PagerDuty (Sev-1) | Low (Routing packets) | Cloudflare / ANRT |

---

## 3. Upstream & Downstream Dependency Topography

```mermaid
graph TD
    Client[Merchant & Customer Devices] --> CF[Cloudflare Edge: WAF, TLS 1.3, DDoS]
    CF --> App[Next.js Standalone Containers]
    
    subgraph Core Application Boundary
        App --> Auth[Auth & Session Engine]
        App --> Ledger[Financial Ledger Engine]
        App --> Ops[Operations & Admin Engine]
        App --> Storage[Storage Client Adapter]
    end
    
    subgraph Data Tier
        Auth --> PG[(Managed PostgreSQL 16)]
        Ledger --> PG
        Ops --> PG
    end
    
    subgraph External Dependencies
        Storage --> R2[Cloudflare R2 Object Storage]
        App --> Payzone[Payzone Morocco Gateway]
        App --> Infobip[Infobip SMS Gateway]
        Cron[Cloudflare Cron Worker] -->|Bearer Token| App
    end
```

---

## 4. Vendor Dependency Health Verification Boundary

> [!IMPORTANT]
> External vendor services (Payzone, Infobip, Cloudflare R2) are monitored continuously via circuit breakers and synthetic probes. Per KREDI reliability standards, an external service is **NEVER assumed healthy** merely because its domain resolves or an API responds to a ping. True health is determined by successful transactional verifications, valid signatures, and timely delivery receipts.
