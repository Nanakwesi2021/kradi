# KREDI MOROCCO — PHASE 24: SMS & PHONE VERIFICATION ARCHITECTURE
**Generated:** October 2026  
**Status:** Architecture Implemented & Verified  
**Target Market:** Morocco  
**Primary Currency:** MAD  

---

## 1. Architectural Overview & Boundaries

KREDI’s SMS and phone verification subsystem operates as a provider-agnostic, decoupled layer within the existing notification and authentication framework.

### Core Architecture Flow

```
[User / Client]
       │
       ▼
[POST /api/auth/request-otp] ──▶ [auth/service.ts]
                                         │
                                         ├─▶ [normalizeMoroccanMobile] (+212 E.164)
                                         ├─▶ [checkAndRecordOtpRateLimits] (Cooldown + Quotas + IP)
                                         ├─▶ [otpChallenges.insert] (HMAC-SHA256, 5-min TTL)
                                         │
                                         ▼
                               [getSmsProvider()]
                                         │
                         ┌───────────────┼───────────────┐
                         ▼               ▼               ▼
                 [InfobipSmsProvider] [TwilioSmsProvider] [SandboxSmsProvider]
                         │               │               │
                         ▼               ▼               ▼
                 (Infobip HTTP v2) (Twilio REST API) (In-Memory Outbox)
```

### Decoupling Invariants
1. **Financial Independence**:
   - Ledger movements (sales, credits, repayments) commit atomically to PostgreSQL.
   - SMS notifications are queued asynchronously via domain events and delivered via background workers.
   - An SMS delivery failure or provider outage **never** rolls back or blocks a financial ledger transaction.
2. **Provider Agnosticism**:
   - The application depends strictly on the `SmsProvider` interface defined in `src/integrations/sms/types.ts`.
   - Domain logic and routes are insulated from vendor-specific response formats, status strings, or signature schemes.
3. **Passwordless Identity Binding**:
   - Mobile numbers in E.164 format (`+2126...` / `+2127...`) are the primary unique key in `users.phone`.
   - Ownership is established solely upon successful atomic consumption of an unexpired, unconsumed OTP challenge.

---

## 2. Core Interfaces & Contracts

### 2.1 Universal Provider Interface (`src/integrations/sms/types.ts`)

```typescript
export interface SmsProvider {
  readonly name: string;
  readonly senderId?: string;

  send(
    db: Executor,
    to: string,
    body: string,
    options?: Partial<SmsSendRequest>,
  ): Promise<SmsSendResult>;

  getCapabilities?(): SmsProviderCapabilities;
  verifyWebhookSignature?(input: WebhookVerificationInput): Promise<boolean>;
  parseDeliveryReceipt?(rawBody: string | Record<string, unknown>): NormalizedDeliveryReceipt | null;
}
```

### 2.2 Provider Capabilities Contract

```typescript
export interface SmsProviderCapabilities {
  readonly supportsDeliveryReceipts: boolean;
  readonly supportsAlphanumericSenderId: boolean;
  readonly supportsIdempotency: boolean;
  readonly maxConcatenatedSegments: number;
}
```

### 2.3 Normalized Results & Delivery Receipts

```typescript
export interface SmsSendResult {
  providerReference: string | null;
  status?: "submitted" | "delivered" | "failed" | "queued" | "expired";
  segments?: number;
  costMinorMad?: number;
  rawResponse?: unknown;
}

export interface NormalizedDeliveryReceipt {
  providerReference: string;
  status: "delivered" | "failed";
  deliveredAt?: Date;
  failureReason?: string;
  rawStatus?: string;
}
```

---

## 3. Provider Implementations

| Provider | File | Primary Use Case | Configuration Keys |
| :--- | :--- | :--- | :--- |
| **Infobip** (Recommended Primary) | `src/integrations/sms/infobip.ts` | Direct Moroccan routing to IAM, Orange, inwi. | `INFOBIP_API_KEY`, `INFOBIP_BASE_URL`, `SMS_SENDER_ID`, `SMS_WEBHOOK_SECRET` |
| **Twilio** (Fallback) | `src/integrations/sms/twilio.ts` | Global automated failover. | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `SMS_SENDER_ID` |
| **Sandbox** | `src/integrations/sms/sandbox.ts` | Staging validation and automated integration tests. | Configured via `SMS_PROVIDER=sandbox` (refused in production). |
| **Dev Outbox** | `src/integrations/sms/provider.ts` | Local offline developer outbox (`/dev/outbox`). | `SMS_PROVIDER=dev-outbox` (refused in production). |

---

## 4. Production Safety Controls

The provider factory `getSmsProvider()` in `src/integrations/sms/provider.ts` enforces four invariant checks at boot and execution:
1. **Production Guard**: `dev-outbox` and `sandbox` are refused if `NODE_ENV === "production"`.
2. **Emergency Kill-Switch**: If `SMS_KILL_SWITCH === "true"` or `SMS_ENABLED === "false"`, `getSmsProvider()` immediately returns `null`, gracefully falling back to `SMS_UNAVAILABLE` without throwing unhandled exceptions.
3. **Missing Credentials Safeguard**: If production credentials are incomplete, the provider logs an error and returns `null` rather than attempting unauthenticated network calls.
4. **Test Override Isolation**: `setSmsProviderForTests(...)` allows unit and integration test suites to install deterministic mock providers without mutating process environment variables.

---

## 5. Webhook & Callback Architecture

Delivery receipts enter via `POST /api/webhooks/sms`:
1. **Authentication**:
   - If the active provider implements `verifyWebhookSignature(...)`, the provider’s native cryptographic check is executed (e.g. Infobip HMAC token, Twilio `X-Twilio-Signature`).
   - If unverified, the system checks the standard KREDI header `X-Kredi-Signature` (`hex(HMAC-SHA256(secret, rawBody))`).
   - Forged or missing signatures return `403 Forbidden`.
2. **Parsing**:
   - The payload is normalized into `{ providerReference, status }` using `provider.parseDeliveryReceipt(...)` or standard Zod schema parsing.
3. **Idempotent State Transition**:
   - `recordDeliveryReceipt(db, providerReference, status)` is called.
   - It only updates notifications where `status = 'sent'` and `providerReference = reference`.
   - Repeated receipts for already delivered messages safely return `{ updated: false }`, ensuring zero state oscillation.
