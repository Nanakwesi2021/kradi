# PHASE 26: PRODUCTION INFRASTRUCTURE & ENVIRONMENT CONFIGURATION
## SECRETS MANAGEMENT & ENVIRONMENT CONFIGURATION SPECIFICATION

**Target Market:** Morocco  
**Audience:** Security Engineers, DevOps, Platform Engineers  
**Tooling:** `src/server/env.ts`, AWS Secrets Manager / Vault / Doppler  
**Status:** Canonical Security Configuration Standard  

---

## 1. Secrets Management Principles

1. **Zero Hardcoded Secrets:** Credentials, API tokens, encryption keys, and connection strings must never exist in Git repositories, Dockerfiles, or documentation.
2. **Startup Validation:** The application validates all environment variables at boot via [`src/server/env.ts`](file:///Users/barnabaseshun/Documents/Kredi/src/server/env.ts). Any missing or malformed production configuration halts execution before requests can be accepted.
3. **Environment Segregation:** Every environment (Local, Test, Staging, Production) maintains completely isolated credential sets. Production secrets must never be copied into staging or development.
4. **Least Privilege & Scoping:** Secrets are scoped specifically to the service requiring them. Frontend client bundles are strictly purged of all server-side environment variables via Next.js `server-only` constraints.
5. **Zero Secret Logging:** Loggers, telemetry agents, and exception trackers automatically mask all headers matching `authorization`, `cookie`, `x-amz-*`, and `*signature*`.

---

## 2. Environment Variable Inventory & Configuration Matrix

| Variable Name | Environment Scope | Format & Validation | Secret? | Description |
|---|---|---|---|---|
| `NODE_ENV` | All | `production \| development \| test` | No | Node.js execution mode. |
| `APP_ENV` | All | `local \| test \| staging \| production` | No | KREDI platform environment tier. |
| `APP_URL` | All | Standard HTTPS URL | No | Public canonical URL (e.g. `https://app.kredi.ma`). |
| `DATABASE_URL` | Staging / Prod | `postgres://user:pass@host:port/db?sslmode=require` | **YES** | Primary PostgreSQL connection string. |
| `KREDI_SECRET` | All | Base64URL string (min 32 characters) | **YES** | Root platform secret for HMAC and AES-256 at-rest encryption. |
| `KREDI_CRON_SECRET` | All | Alphanumeric string (min 16 characters) | **YES** | Bearer token for authenticating `/api/internal/jobs/*`. |
| `SMS_PROVIDER` | All | `dev-outbox \| sandbox \| infobip \| twilio` | No | Selected SMS delivery adapter. |
| `INFOBIP_API_KEY` | Staging / Prod | Secret hex string | **YES** | Primary SMS gateway API token. |
| `INFOBIP_BASE_URL` | Staging / Prod | HTTPS URL | No | Infobip regional endpoint URL. |
| `PAYMENT_PROVIDER` | All | `none \| sandbox \| payzone` | No | Selected payment gateway adapter. |
| `PAYZONE_MERCHANT_ID` | Staging / Prod | Alphanumeric merchant ID | No | Payzone Morocco merchant identifier. |
| `PAYZONE_SECRET_KEY` | Staging / Prod | High-entropy secret key | **YES** | Payzone transaction signing secret. |
| `PAYZONE_WEBHOOK_SECRET`| Staging / Prod | High-entropy secret key | **YES** | Payzone webhook HMAC-SHA256 verification key. |
| `STORAGE_PROVIDER` | All | `sandbox \| r2 \| s3` | No | Selected object storage client. |
| `R2_ACCOUNT_ID` | Staging / Prod | Cloudflare 32-hex account ID | No | Cloudflare account identifier. |
| `R2_ACCESS_KEY_ID` | Staging / Prod | S3-compatible Access Key ID | No | Cloudflare R2 access credential. |
| `R2_SECRET_ACCESS_KEY` | Staging / Prod | S3-compatible Secret Access Key | **YES** | Cloudflare R2 SigV4 signing secret. |
| `R2_BUCKET_NAME` | Staging / Prod | Lowercase bucket name | No | Target private object storage bucket. |
| `KREDI_DB_POOL_MAX` | All | Integer (default 10) | No | Maximum client connection pool per container. |
| `KREDI_DB_STATEMENT_TIMEOUT_MS`| All | Integer ms (default 15000) | No | Query execution timeout ceiling. |

---

## 3. Secret Rotation & Revocation Procedures

### 3.1 Platform Secret (`KREDI_SECRET`)
- **Impact:** Encrypts sensitive fields at rest using AES-256-GCM (`v1.<iv>.<tag>.<bodybody>`).
- **Rotation Procedure:**
  1. Deploy new application release supporting dual-key decryption (primary key for new writes, secondary key for legacy reads).
  2. Run background migration re-encrypting existing database rows with new primary key.
  3. Retire legacy key and enforce single-key configuration.

### 3.2 Scheduled Job Secret (`KREDI_CRON_SECRET`)
- **Impact:** Authenticates external cron triggers.
- **Rotation Procedure:**
  1. Generate new 32-byte token: `node -e "console.log(crypto.randomBytes(32).toString('hex'))"`.
  2. Update secret in AWS Secrets Manager / PaaS environment.
  3. Update Cloudflare Cron Trigger / EventBridge Scheduler authorization header.
  4. Verify `/api/internal/jobs/notifications` answers HTTP 200.

### 3.3 Gateway Webhook Secrets (`PAYZONE_WEBHOOK_SECRET`, `SMS_WEBHOOK_SECRET`)
- **Rotation Procedure:**
  1. Generate new webhook secret in provider dashboard (Payzone / Infobip).
  2. Update environment secret in KREDI.
  3. Dispatch test webhook and verify HTTP 200 outcome in `payment_webhooks` table.
