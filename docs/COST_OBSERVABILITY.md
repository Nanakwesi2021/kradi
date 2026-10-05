# Cost observability (Phase 16 §59)

**Status:**
- No hosting, SMS, payment or AI contract exists, so **every price below is NOT MEASURED** and every volume is MODELED (CAPACITY_PLAN.md).
- Prices must be filled in from the actual contracts.
- The goal of this document is that every cost driver has (1) a usage signal KREDI already records, (2) a daily view, and (3) a spike alert.

## Cost drivers and the signals that exist today

| Driver | Usage signal (exists) | Unit to price | Spike alert |
|---|---|---|---|
| Compute (app instances) | Request count and latency (`metrics.ts`, logs) | Instance-hours | Instances above the autoscaling plan for > 1 day |
| Database | `pg_database_size`, CPU, IOPS (provider) | GB-month, vCPU-hours, IOPS | Growth > 2× the 7-day trend |
| Storage / backups | Backup size (measured: 190 MB dump per 1.46 GB DB) | GB-month × retention | — |
| CDN / bandwidth | Per-page bytes (PERFORMANCE_BUDGET.md: ~190 KB JS gzip first load, cached afterwards) | GB egress | Egress > 2× trend |
| Logs | Lines per request (~0.6 KB); `event` mix | GB ingested | Ingestion > 2× trend (usually a log loop) |
| Monitoring | Series count: bounded route labels (`routeLabel`) | Series / hosts | — |
| SMS | `notifications` and `notification_attempts` (per channel, provider, template, shop) | Per message segment | > 2× the 7-day daily average, or one shop > 5% of all messages in a day |
| WhatsApp / email / push | Same tables (channel) | Per conversation / message | Same |
| OTP SMS | `auth.otp_requested` audit + OTP rate limits | Per message | > 3× baseline (abuse) |
| AI | `ai_usage_events` (tokens, model, shop) and budget (Phase 12) | Tokens × price | Budget threshold (built in Phase 12) |
| Payment provider fees | `payments`, `payment_attempts` (amount, status) | % + fixed per transaction | Failure ratio spikes (retries cost money) |
| Webhooks (egress) | `webhook_deliveries` attempts | Negligible | Dead letters growing (retry storm) |

## Daily cost view (to build when the providers exist)

A daily job (or a BI query) multiplies the usage counts above by the contracted unit prices from `platform_settings`, and stores one row per day per driver and per merchant for the per-tenant drivers (SMS, AI, payment fees). The cost per active shop is the number to watch against plan prices (ENTERPRISE_BILLING.md).

## Rules

- **Never cut reliability or security for cost.** Retention of the ledger and audit logs, backups, `statement_timeout`, idempotency and integrity checks are not cost levers.
- **Cost levers, in order:**
  1. reminder policy caps (already per shop);
  2. WhatsApp instead of SMS where cheaper;
  3. log sampling of info-level `api` lines for GETs (never errors, never money);
  4. right-sizing instances from measured utilisation;
  5. read replica only when reporting load justifies it.
- **A per-tenant SMS cap is P3 (not built).** Today one shop's reminders are capped by the reminder policy, but receipts are not capped.
