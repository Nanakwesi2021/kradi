# PHASE 26: PRODUCTION INFRASTRUCTURE & ENVIRONMENT CONFIGURATION
## PRODUCTION INFRASTRUCTURE ARCHITECTURE

**Execution Platform:** Antigravity  
**Target Market:** Morocco  
**Primary Currency:** MAD (Moroccan Dirham)  
**Date:** 2026-10-09  
**Status:** Canonical System Architecture Specification  

---

## 1. Executive Summary & Design Principles

KREDI's production infrastructure is designed around three architectural pillars:
1. **Low Operational Complexity:** Standard Node.js runtime and managed PostgreSQL rather than over-engineered microservices or unmanaged clusters.
2. **Strict Multi-Tenant & Environment Isolation:** Dedicated VPCs, isolated database instances, and independent credential stores across Local, Test, Staging, and Production.
3. **Low Latency & High Regional Availability for Morocco:** Primary edge routing and DNS termination optimized for Moroccan MNOs (Maroc Telecom, Inwi, Orange Maroc) with compute and database hosted in close geographic proximity (Western Europe / Southern Europe, e.g., Paris/Madrid/Frankfurt, with sub-35ms RTT to Casablanca/Rabat).

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                       CLOUDFLARE EDGE & SECURITY PERIMETER                  │
│   - Global Anycast DNS: app.kredi.ma, api.kredi.ma                          │
│   - TLS 1.3 Termination (Strict), HSTS, DDoS Protection                     │
│   - Cloudflare WAF: Rate limiting on /api/auth/* & /api/webhooks/*          │
│   - Cloudflare Cron Triggers: Dispatches scheduled jobs to internal API     │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │ HTTPS (Origin TLS Full Strict)
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                     APPLICATION RUNTIME CLUSTER (DOCKER / PAAS)             │
│   - Next.js 16 (Turbopack standalone server output, Node.js 20+ LTS)        │
│   - Non-root container execution (UID 1001: nodejs)                         │
│   - Horizontal Pod Autoscaling (HPA: min 2, max 10 instances)              │
│   - Health Probes: Liveness (/api/health/live), Readiness (/api/health/ready│
│   - In-Process Rate Limiter & Circuit Breakers (15s timeouts)               │
└──────────────┬───────────────────────┬───────────────────────┬──────────────┘
               │                       │                       │
               │ PostgreSQL Wire       │ AWS SigV4 Presigned   │ Outbound HTTPS
               │ (TLS Required, Pool)  │ (Zero Egress Fees)    │ (HMAC Signed)
               ▼                       ▼                       ▼
┌──────────────────────────┐ ┌───────────────────┐ ┌──────────────────────────┐
│    MANAGED POSTGRESQL    │ │   CLOUDFLARE R2   │ │   EXTERNAL GATEWAYS      │
│   PostgreSQL 16 Engine   │ │  OBJECT STORAGE   │ │   - Payzone (Payments)   │
│   - Dedicated DB Role    │ │  - Private bucket │ │   - Infobip (SMS / OTP)  │
│   - PgBouncer Pooling    │ │  - 15m presigned  │ │   - Sentry (Telemetry)   │
│   - Encrypted at rest    │ │  - Scoped by      │ │                          │
│   - Automated WAL & PITR │ │    tenantId       │ │                          │
└──────────────────────────┘ └───────────────────┘ └──────────────────────────┘
```

---

## 2. Component Evaluation & Selection

### 2.1 Application Hosting Runtime
- **Options Evaluated:**
  - *Option A: Vercel / Cloudflare Workers:* High serverless cold starts on heavy relational queries; vendor-specific connection pooling constraints.
  - *Option B: Self-Managed Kubernetes (EKS / GKE):* Excessive operational overhead for a 2-person SRE team.
  - *Option C: Containerized PaaS / Managed VM (Fly.io / AWS ECS Fargate / Render):* Standard Docker container running Next.js standalone server, persistent connection pooling, sub-30ms cold-start resilience.
- **Selection:** **AWS ECS Fargate or Managed Container PaaS** running standard Next.js standalone container on Node 20 LTS.

### 2.2 Managed PostgreSQL Database
- **Requirements:** PostgreSQL 15 or 16, pg_trgm extension, active trigger execution, transactional DDL migrations, connection pooling.
- **Selection:** **AWS RDS PostgreSQL 16 (Multi-AZ)** or **Managed Supabase/Neon Dedicated Enterprise Instance**.
- **Configuration:** Multi-AZ standby replica, automated daily snapshots (30-day retention), Point-In-Time Recovery (PITR) with continuous WAL archiving, SSL/TLS connection enforcement (`sslmode=require`), PgBouncer connection pooler.

### 2.3 Object Storage
- **Selection:** **Cloudflare R2 Storage (S3-compatible API)**.
- **Rationale:** Zero egress fees (crucial for merchant logos, product photos, and customer receipt PDF downloads), global CDN edge acceleration, full compatibility with standard AWS SigV4 presigned upload and download URLs.

### 2.4 External Scheduled Job Execution
- **Selection:** **Cloudflare Cron Triggers** or **AWS EventBridge Scheduler**.
- **Execution Mechanism:** Dispatches automated HTTP POST requests to `https://api.kredi.ma/api/internal/jobs/{job}` with `Authorization: Bearer $KREDI_CRON_SECRET` on configured schedules (60s, 300s, 900s, 3600s).

---

## 3. Provisioning Boundary: Planned vs Configured vs Verified

| Subsystem | Architectural Status | Implementation Status | Verification Evidence |
|---|---|---|---|
| **Application Runtime** | Next.js Standalone Container | Configured & Tested | `next build` passes in 16.1s; standalone output verified. |
| **Database Engine** | Managed PostgreSQL 16 | Tested on isolated PG 16.15 | 21 migrations applied cleanly; dry-run plan verified. |
| **Object Storage** | Cloudflare R2 | Adapter Implemented (`src/integrations/storage/`) | `tests/phase26/infrastructure.test.ts` (11/11 PASS). |
| **Scheduled Jobs** | Cloudflare Cron / EventBridge | Endpoints Secured (`src/app/api/internal/jobs/`) | Route security verified; 404/403 gates tested. |
| **SMS Gateway** | Infobip (Primary) / Twilio (Fallback) | Adapters Implemented (`src/integrations/sms/`) | Phase 24 suite passed (14/14 tests). |
| **Payment Gateway** | Payzone (Primary) / CMI (Fallback) | Adapter Implemented (`src/integrations/payments/`) | Phase 25 suite passed (15/15 tests). |
| **Secrets Management** | Vault / Secret Manager | Schema Implemented (`src/server/env.ts`) | Strict Zod production gates tested. |

*Disclaimer: In strict compliance with Phase 26 rules, cloud hosting infrastructure has been architected and locally validated against test engines; no live cloud production accounts have been modified or billed without explicit user authorization.*
