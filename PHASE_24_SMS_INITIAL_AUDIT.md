# KREDI MOROCCO — PHASE 24: INITIAL SMS & PHONE VERIFICATION AUDIT
**Generated:** October 2026  
**Status:** Audit Complete  
**Scope:** Authentication, OTP Infrastructure, Phone Number Model, Notification Pipelines, Existing Adapters, Background Jobs, Security & Localization

---

## 1. Executive Summary

This pre-flight audit inspects KREDI's existing codebase to establish the exact baseline for phone verification, one-time passwords (OTP), and SMS notification delivery prior to implementing real SMS gateway capabilities.

### Key Audit Findings
1. **Authentication Architecture**: KREDI implements a passwordless, phone-first authentication model. Mobile phone numbers in E.164 Moroccan format (`+2126...` / `+2127...`) serve as the primary user identity in `users.phone`.
2. **OTP Generation & Verification**:
   - Generation is cryptographically secure via Node.js `randomInt(0, 1_000_000)` producing 6-digit zero-padded numeric codes.
   - OTP codes are **never stored in plaintext** in the database. `otp_challenges.code_hash` stores an HMAC-SHA256 hash using the server secret (`hmac("otp:${phone}:${code}")`).
   - Challenges expire in **5 minutes** (`OTP_TTL_MS = 5 * 60 * 1000`).
   - Maximum failed attempts: **5 attempts** (`OTP_MAX_ATTEMPTS = 5`). Exceeding this marks the challenge locked (`OTP_LOCKED`).
   - Consumption is atomic in a PostgreSQL transaction (`consumed_at = now() WHERE consumed_at IS NULL`). Replay attempts are refused (`OTP_EXPIRED`).
3. **Rate Limiting Baseline**:
   - Sliding-window counter backed by `rate_limits` table:
     - Per-phone 10-minute window: 3 requests max (`OTP_PER_PHONE_10MIN = 3`).
     - Per-phone 24-hour window: 10 requests max (`OTP_PER_PHONE_DAY = 10`).
   - **Gaps Identified**:
     - No explicit 60-second resend cooldown enforced on the server (client receives `resendAfterSeconds: 60`, but immediate rapid requests within the 3/10m quota are permitted).
     - No IP-level abuse rate limiting for OTP requests.
     - No outbound volume cap to protect against catastrophic billing loops.
4. **Phone Normalization**:
   - Managed in `src/lib/phone.ts` (`normalizeMoroccanMobile`).
   - Strictly enforces Moroccan mobile prefixes starting with `+212 6` or `+212 7` and exactly 9 national digits.
   - Landlines (`05...`) and malformed inputs are correctly rejected.
5. **Notification Engine & Existing SMS Adapter**:
   - Managed in `src/server/domain/notifications.ts` and `src/integrations/sms/provider.ts`.
   - Outbox pattern via `domain_events` -> `notifications` -> `notification_attempts`.
   - Current provider is `DevOutboxProvider` writing to `dev_outbox` table. In production (`NODE_ENV === "production"`), `getSmsProvider()` returns `null`, causing messages to be marked `skipped: provider_unavailable`.
   - Webhook callback route exists at `src/app/api/webhooks/sms/route.ts` validating `X-Kredi-Signature = hex(HMAC-SHA256(secret, rawBody))`.
6. **Financial Independence Invariant**:
   - Verified that domain events are written in the same transaction as ledger movements, but **actual SMS notification delivery occurs asynchronously** (`processNotifications()`).
   - Failure of the SMS provider never rolls back or alters any ledger transaction.
7. **Localization**:
   - Fully localized templates exist for English (`en`), French (`fr`), and Moroccan Darija in Arabic script (`ar`) in `src/notifications/templates/`.

---

## 2. Component Inspection Matrix

| Domain / Component | File Location | Existing State | Findings & Readiness |
| :--- | :--- | :--- | :--- |
| **User Phone Model** | `src/server/db/schema.ts` (`users`) | Implemented | `phone` text column unique, indexed, stores E.164 format. |
| **Phone Normalization** | `src/lib/phone.ts` | Implemented | Rejects landlines & invalid lengths; converts `06/07`, `00212`, `212` to `+212[67]XXXXXXXX`. |
| **OTP Storage** | `src/server/db/schema.ts` (`otp_challenges`) | Implemented | Stores `phone`, `purpose`, `code_hash`, `attempts`, `expires_at`, `consumed_at`. |
| **OTP Service** | `src/server/auth/service.ts` | Implemented | Cryptographic generation, HMAC hash, 5-min TTL, 5-attempt lockout, atomic consumption. |
| **OTP Routes** | `src/app/api/auth/request-otp/route.ts`, `verify-otp/route.ts` | Implemented | Passwordless onboarding/login; session cookie issuance; returns `next` path. |
| **SMS Provider Boundary** | `src/integrations/sms/provider.ts` | Partial | Only `dev-outbox` exists. No real gateway adapters (Infobip, Twilio, Orange) exist. |
| **Channel Dispatcher** | `src/integrations/messaging/channels.ts` | Implemented | `SmsAdapter` delegates to `SmsProvider.send`. Passes `idempotencyKey`. |
| **Notification Engine** | `src/server/domain/notifications.ts` | Implemented | Leased workers, 5 bounded retries, exponential backoff (30s to 30m), circuit breaker. |
| **Delivery Receipts** | `src/app/api/webhooks/sms/route.ts` | Partial | Basic HMAC route; does not yet support provider-specific signatures or webhook formats. |
| **Templates & i18n** | `src/notifications/templates/` | Implemented | `account_access_code` and 10 transactional templates in `en`, `fr`, `ar`. |
| **Background Runner** | `src/server/jobs/index.ts` | Implemented | `notifications` job runs `processNotifications(db)` on cron and background worker. |
| **Security & Redaction** | `src/server/log.ts` | Implemented | Sensitive keys (`password`, `otp`, `code`, `token`, `secret`) automatically redacted. |

---

## 3. Detailed Baseline Analysis

### 3.1 Authentication & OTP Security
- **Generation**: `crypto.randomInt(0, 1_000_000).toString().padStart(6, "0")`. This avoids `Math.random()` predictability.
- **Keyed Hash**: `codeHash(phone, code) = hmac("otp:${phone}:${code}")`. Even if a read replica or database backup were exposed, attackers cannot reverse the 6-digit code without the server secret `KREDI_SECRET`.
- **Lockout**: Incrementing `attempts` on every failed attempt with `attemptsLeft` calculation. At 5 failed attempts, the code is locked (`OTP_LOCKED`).
- **Single-Use**: `consumedAt` is updated in a transaction with `WHERE consumed_at IS NULL`. A race condition cannot consume the challenge twice.

### 3.2 Rate Limiting & Abuse Gaps
Currently in `src/server/auth/service.ts`:
```typescript
if (
  (await hitRateLimit(db, `otp:10m:${phone}`, OTP_PER_PHONE_10MIN, 10 * MINUTE)) ||
  (await hitRateLimit(db, `otp:day:${phone}`, OTP_PER_PHONE_DAY, 24 * 60 * MINUTE))
) {
  throw new AppError("RATE_LIMITED");
}
```
**Deficiencies**:
1. **Lack of Resend Cooldown**: A user or script can request 3 OTPs within 2 seconds before hitting `OTP_PER_PHONE_10MIN`. A 60-second cooldown bucket `otp:cooldown:${phone}` is required.
2. **Missing IP-Level Rate Limiting**: An attacker could iterate through sequential Moroccan phone numbers from a single IP, generating hundreds of SMS dispatches. An IP bucket `otp:ip:10m:${ip}` is required.
3. **Missing Global Outbound Volume Cap**: No safeguard exists if a bot farm attempts distributed requests across many numbers. A global daily budget/volume cap must trip an alert or circuit breaker.

### 3.3 SMS Provider Interface Deficiencies
`src/integrations/sms/provider.ts` currently defines:
```typescript
export interface SmsProvider {
  readonly name: string;
  send(db: Executor, to: string, body: string): Promise<{ providerReference: string | null }>;
}
```
**Deficiencies**:
1. Does not expose `senderId` or provider capabilities (delivery receipts, alphanumeric sender ID, maximum concatenation segments).
2. Does not accept options such as `idempotencyKey` or correlation tracking directly.
3. Does not provide provider-specific delivery webhook parsing or signature verification.
4. In production, `getSmsProvider()` returns `null`, meaning no SMS gateway can be configured without modifying code.

---

## 4. Phase 23 Gate Validation
- Phase 23 completed with a clean **GO** verdict.
- 0 database corruption risks, 0 ledger isolation issues, and 0 unresolved financial integrity defects.
- All 151 tables and 21 migrations validated on clean PostgreSQL 16.
- Conclusion: Safe to proceed with Phase 24 external service integration.

---

## 5. Required Phase 24 Action Plan
1. **Provider Evaluation**: Complete comprehensive benchmark of Infobip, Orange Partner, and Twilio for Moroccan telecoms (`PHASE_24_SMS_PROVIDER_EVALUATION.md`).
2. **Unified Architecture**:
   - Define modern, provider-agnostic interfaces in `src/integrations/sms/types.ts`.
   - Maintain full backwards compatibility with `SmsProvider.send(db, to, body)`.
   - Implement **Infobip** adapter (recommended primary) and **Twilio** adapter (recommended fallback).
   - Implement **Sandbox/Mock** provider for reliable automated testing and staging.
3. **Hardened Abuse & Cost Controls**:
   - Add 60-second cooldown rate limit per phone.
   - Add IP rate limit (10 per 10 minutes).
   - Add daily volume budget monitor.
   - Add emergency kill switch (`SMS_KILL_SWITCH=true`).
4. **Enhanced Webhook Route**:
   - Allow dynamic provider webhook routing and signature verification (Infobip, Twilio, KREDI HMAC).
5. **Full Test Suite & Reports**:
   - Unit tests, integration tests, security abuse tests, and staging verification.
