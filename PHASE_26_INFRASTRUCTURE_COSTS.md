# KREDI MOROCCO — PHASE 26: INFRASTRUCTURE COST MODEL & CAPACITY PLANNING

**Target Market:** Morocco  
**Primary Currency:** Moroccan Dirham (MAD) / USD Reference  
**Exchange Rate Reference:** $1\text{ USD} \approx 10.0\text{ MAD}$  
**Document Identifier:** `PHASE_26_INFRASTRUCTURE_COSTS.md`  

---

## 1. Executive Summary & Cost Philosophy

KREDI's infrastructure architecture is designed for capital efficiency and low operational overhead. By pairing Next.js standalone container execution with managed PostgreSQL and Cloudflare R2 (zero egress fees), KREDI achieves a lean baseline hosting profile suitable for the Moroccan pilot while establishing predictable linear cost scaling as transaction volume expands.

> [!NOTE]
> All rates are categorized as either **Verified Fixed Pricing** (published cloud provider rate cards) or **Activity-Dependent Estimates** (variable based on merchant transaction volume).

---

## 2. Fixed Infrastructure Baseline (Staging & Production)

The following matrix covers the fixed infrastructure required to operate KREDI in a dual-environment topology (Staging + Production):

| Service Component | Provider / Tier | Specifications | Verified Rate (USD) | Estimated (MAD) |
| :--- | :--- | :--- | :--- | :--- |
| **Managed PostgreSQL (Prod)** | AWS RDS / Neon / Aiven | PostgreSQL 16, 2 vCPU, 4GB RAM, 20GB gp3 storage | $42.00 / mo | 420 MAD / mo |
| **Managed PostgreSQL (Staging)** | Shared / Burstable tier | PostgreSQL 16, 1 vCPU, 1GB RAM, 10GB storage | $15.00 / mo | 150 MAD / mo |
| **Application Containers (Prod)** | ECS Fargate / Cloud Run | 2 instances (1 vCPU, 1GB RAM each) high availability | $32.00 / mo | 320 MAD / mo |
| **Application Container (Staging)** | Container runtime | 1 instance (0.5 vCPU, 512MB RAM) | $8.00 / mo | 80 MAD / mo |
| **Object Storage (R2)** | Cloudflare R2 | 25GB storage, 1M class A writes, 10M class B reads | $0.50 / mo | 5 MAD / mo |
| **Egress Bandwidth** | Cloudflare R2 | Unlimited egress to public internet & clients | **$0.00** (Free) | **0 MAD** |
| **Edge WAF & DNS** | Cloudflare Pro / Business | Advanced WAF, Rate Limiting, TLS 1.3, DDoS protection | $20.00 / mo | 200 MAD / mo |
| **Scheduled Job Scheduler** | Cloudflare Cron / Cloud Scheduler | 7 recurring jobs (60s to 3600s intervals) | $0.00 / mo | 0 MAD / mo |
| **Error Tracking** | Sentry (Team Tier) | 50,000 events / month, PII scrubbed | $26.00 / mo | 260 MAD / mo |
| **Domain Registration** | `.ma` Registrar | Moroccan national domain (`kredi.ma`) | $1.25 / mo ($15/yr) | 12.5 MAD / mo |
| **TOTAL FIXED BASELINE** | — | — | **$144.75 / mo** | **~1,447 MAD / mo** |

*Note: In initial single-region bootstrap or developer pilot configurations, staging and burstable instances can reduce the fixed baseline to ~$65.00 / mo (~650 MAD).*

---

## 3. Variable Operational Costs (Volume-Driven)

Variable costs scale directly with Moroccan merchant sign-ups, customer OTP authentications, and payment collections:

### 3.1 SMS Verification & Notifications (Infobip)
- **Verified Unit Cost:** ~0.34 to 0.38 MAD per domestic Moroccan SMS delivery (~$0.036 USD).
- **Volume Scenarios:**
  - **Tier A (1,000 SMS / mo):** 360 MAD (~$36 USD).
  - **Tier B (5,000 SMS / mo):** 1,800 MAD (~$180 USD).
  - **Tier C (20,000 SMS / mo):** 7,200 MAD (~$720 USD).

### 3.2 Digital Payment Processing (Payzone Morocco)
- **Fee Structure:** Standard merchant interchange fee: ~2.2% to 2.8% + fixed 1.5 MAD per successful transaction (negotiated per merchant category code).
- **Cost Treatment:** Deducted automatically at settlement by the acquiring bank/gateway; does not represent a direct infrastructure invoice to KREDI.

### 3.3 Database Backups & WAL Archiving
- **Storage Cost:** S3 / R2 Standard storage at $0.015 / GB-month.
- **Projected Footprint:** Daily base dumps (5MB to 50MB) + 30-day WAL retention: $< $1.00 / mo (< 10 MAD / mo).

---

## 4. Projected Total Cost by Pilot Phase

| Phase / Scale Stage | Merchant Base | Monthly Transactions | Est. Fixed Cost | Est. Variable Cost | Total Est. Monthly Cost |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Staging & Audit (Current)** | 0 (Synthetic tests) | 0 | $65.00 | $0.00 | **$65.00 (650 MAD)** |
| **Pilot Launch (Stage 1)** | 50 merchants | 2,500 transactions | $145.00 | $90.00 | **$235.00 (2,350 MAD)** |
| **Commercial Pilot (Stage 2)**| 250 merchants | 15,000 transactions | $175.00 | $540.00 | **$715.00 (7,150 MAD)** |
| **Regional Expansion (Stage 3)**| 1,000 merchants | 75,000 transactions | $260.00 | $2,700.00 | **$2,960.00 (29,600 MAD)** |

---

## 5. Spending Controls, Quotas & Financial Guardrails

To prevent unexpected billing surges:
1. **Cloudflare Spending Alert:** Notification threshold configured at $50/mo on R2 and Workers usage.
2. **Infobip Pre-paid Safety Cap:** SMS account operates on a prepaid balance model with an automated alert when credits drop below 500 MAD, preventing runaway OTP exhaustion attacks.
3. **AWS / Cloud Budget Alerts:**
   - Budget set at $200.00 / mo.
   - PagerDuty notification triggered at 80% ($160.00) of forecasted monthly spend.
4. **Rate Limit Dampeners:** Cloudflare WAF rate limits mitigate high-volume DDoS floods before they reach backend application containers or database connection pools.
