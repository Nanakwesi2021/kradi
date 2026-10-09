# KREDI MOROCCO — PHASE 27: PRODUCTION STRUCTURED LOGGING STANDARD

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_LOGGING_STANDARD.md`  

---

## 1. Executive Summary & Policy Statement

In a financial platform handling merchant money, credit accounting, and customer data, logging is both an essential reliability tool and a high-risk vector for security vulnerabilities. This standard establishes strict, immutable logging rules for all KREDI services:

1. **Structured JSON:** All logs are emitted as single-line, machine-parseable JSON objects to standard output (`stdout` for `info`, `stderr` for `warn` and `error`).
2. **Deterministic Context:** Every line carries standardized contextual metadata (W3C trace ID, request ID, span ID, actor ID, shop ID) injected transparently via Node.js `AsyncLocalStorage`.
3. **Zero Secrets & Zero Credentials:** Passwords, OTP codes, session tokens, API keys, card numbers, CVVs, and HMAC signatures are unconditionally scrubbed before serialization.
4. **No Raw Payload Dumps:** Logging entire payment gateway webhooks, authentication requests, or customer identity documents is strictly prohibited.

---

## 2. Standardized Log Envelope Schema

Every log entry emitted by `src/server/log.ts` adheres to the following JSON schema:

```typescript
interface LogEnvelope {
  // Temporal & Level
  ts: string;                 // ISO-8601 UTC timestamp (e.g. "2026-10-09T21:40:00.123Z")
  level: "info" | "warn" | "error"; // Severity level
  event: string;              // Standard dot-notated event name (e.g. "transaction.posted")

  // Tracing & Request Context (injected from AsyncLocalStorage)
  requestId?: string;         // Unique request identifier (e.g. "req_01h8x9...")
  traceId?: string;           // 32-hex W3C Trace ID (e.g. "4bf92f3577b34da6a3ce929d0e0e4736")
  spanId?: string;            // 16-hex W3C Span ID (e.g. "00f067aa0ba902b7")
  operation?: string;         // High-level operation (e.g. "job:integrity", "checkout:pos")

  // Multi-Tenant & Actor Context
  actorId?: string;           // User ID performing action (e.g. "usr_11...")
  shopId?: string;            // Shop ID scoping the action (e.g. "shp_22...")
  organizationId?: string;    // Organization ID scoping the action (e.g. "org_33...")

  // Operational Telemetry
  ms?: number;                // Execution duration in milliseconds
  status?: string;            // Outcome status ("succeeded", "failed", "skipped")
  alert?: boolean;            // True if this log event serves as an automated alerting hook

  // Error Context (Error level only)
  error?: {
    name: string;             // Error class name (e.g. "AppError", "PgError")
    message: string;          // Human-readable message without secrets
    stack?: string;           // Stack trace (retained server-side only; omitted from client JSON)
    cause?: unknown;          // Nested cause if present
  };

  // Custom Event Attributes
  [key: string]: unknown;
}
```

---

## 3. PII & Secret Redaction Specification

### 3.1 Code-Level Redaction Mechanism
Redaction is implemented recursively in `src/server/log.ts` using the regular expression:
```typescript
const SENSITIVE_KEY_RE =
  /^(password|otp|code|token|secret|authorization|cookie|card|cvv|api_?key|key_?hash|signature)/i;
```

Any object property whose key matches `SENSITIVE_KEY_RE` is unconditionally overwritten with `"[REDACTED]"`.

### 3.2 Forbidden Fields (Never to be Logged)

| Category | Forbidden Attributes | Permitted Safe Alternatives |
| :--- | :--- | :--- |
| **Authentication** | Cleartext password, plain OTP, auth cookie | Auth method (`"otp"`), outcome (`"success"` / `"failed"`), attempt count |
| **Payment Cards** | Full PAN, CVV, CVV2, expiry, track data | Payment method (`"card"`), card brand (`"CMI"`, `"Visa"`), last 4 digits (`"1234"`) |
| **API Keys & Secrets** | Bearer token, webhook secret, private key | Key prefix (`"kr_live_"`), key ID (`"key_01..."`), key hash |
| **Customer PII** | Full national ID (CIN) image, personal notes | Customer ID (`"cst_..."`), masked phone (`"+2126****1234"` or `sha256(phone)`) |
| **Financial Ledgers**| Full customer debt balance dump | Transaction reference (`"TRX-..."`), transaction amount minor (`15000`) |

---

## 4. Event Naming Conventions & Severity Tiers

Event names follow the pattern: `<domain>.<action_or_state>`.

### 4.1 Severity Definitions

- **`level: "error"` (Immediate attention required):**
  - Unhandled server exceptions (`5xx`).
  - Financial ledger integrity check violations (`integrity.violation`).
  - Reconciliation mismatches (`payment.reconciliation_mismatch`).
  - Circuit breaker trips (`circuit.opened`).
  - Background job timeout or terminal crash (`job.failed`).
- **`level: "warn"` (Degraded performance or transient fault):**
  - Upstream provider retries or rate-limit warnings.
  - Webhook delivery failures transitioning to retry (`webhook.retrying`).
  - Sync conflict rate exceeding warning threshold.
  - Admin permission denial (`admin.denied`).
- **`level: "info"` (Normal operational milestones):**
  - Transaction posted successfully (`transaction.posted`).
  - Daily reconciliation batch completed (`reconciliation.completed`).
  - Scheduled job finished (`job.succeeded`).
  - Merchant login succeeded (`auth.login_succeeded`).

---

## 5. Log Shipping, Retention & Access Governance

1. **Local & Development Environment:**
   - In test runs (`KREDI_DB=memory`), non-error logs are suppressed to keep test runner output concise.
2. **Production Shipping:**
   - Container `stdout`/`stderr` collected via Docker logging driver or AWS CloudWatch Container Insights / Vector agent.
   - Shipped via TLS 1.3 to centralized, immutable log storage (AWS CloudWatch Logs / Grafana Loki).
3. **Retention Policy:**
   - **Operational logs:** 90 days rolling retention.
   - **Audit and financial events (`audit_logs` table):** 7 years immutable retention per Moroccan commercial accounting law (Article 19).
4. **Access Control:**
   - Read access to centralized production logs is restricted to authorized SRE and Security Engineers via multi-factor authentication.
   - Raw production logs are inaccessible to third-party integrations, merchant clients, or public users.
