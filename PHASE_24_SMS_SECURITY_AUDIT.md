# KREDI MOROCCO — PHASE 24: SMS & AUTHENTICATION SECURITY AUDIT
**Generated:** October 2026  
**Status:** Audit Passed  
**Scope:** OTP Security, Abuse Defense, Toll Fraud Mitigation, Webhook Authenticity, Credential Redaction

---

## 1. Threat Modeling & Threat Vectors

| Threat Vector | Description | Severity | Mitigation & Verification in KREDI |
| :--- | :--- | :--- | :--- |
| **SMS Pumping / Toll Fraud** | Attackers use automated bots to request high volumes of OTPs to generate carrier costs. | **Critical** | Strict E.164 Moroccan mobile validation (+212 6/7 only; international/premium numbers blocked); 60s cooldown; IP rate limiting; daily volume caps. |
| **OTP Brute-Force** | Attackers guess the 6-digit numeric OTP code before expiry. | **High** | 5 failed attempts locks the challenge (`OTP_LOCKED`). Success probability is $5 / 1,000,000 = 0.0005\%$. |
| **Challenge Replay** | Replaying an already-verified code to generate additional sessions. | **High** | Atomic database consumption (`consumed_at = now() WHERE consumed_at IS NULL`). A code can open exactly one session. |
| **Account Enumeration** | Determining whether a phone number belongs to an existing user via OTP response. | **Medium** | Generic responses: `requestOtp` returns identical payload `{ phone, expiresAt }` whether the number is registered or new. |
| **Cross-Phone Replay** | Requesting an OTP on Phone A and attempting to verify it for Phone B. | **High** | Challenge check matches `WHERE phone = input_phone`. Code hash is salted with the phone: `hmac("otp:${phone}:${code}")`. |
| **Webhook Forgery** | Submitting fake delivery receipts to alter message states. | **High** | Cryptographic signature validation (`X-Kredi-Signature`, `X-Callback-Signature`, `X-Twilio-Signature`). Forged signatures rejected with `403`. |
| **Credential / OTP Leakage** | Plaintext codes or API keys leaking into logs, analytics, or error traces. | **Critical** | Automatic regex redaction (`SENSITIVE_KEY_RE` in `src/server/log.ts`). Codes hashed with HMAC in database. |

---

## 2. In-Depth Security Analysis

### 2.1 Cryptographic Randomness
OTP codes are generated using:
```typescript
const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
```
`node:crypto.randomInt` utilizes the OS cryptographically secure pseudo-random number generator (CSPRNG, `/dev/urandom` / `arc4random`), completely eliminating PRNG predictability.

### 2.2 Keyed Hashing & Storage Security
Plaintext OTP codes are **never** persisted to the database.
```typescript
const codeHash = (phone: string, code: string) => hmac(`otp:${phone}:${code}`);
```
- `hmac(...)` utilizes HMAC-SHA256 with the server-side environment secret `KREDI_SECRET`.
- The phone number is included in the HMAC payload, ensuring that even if two users received identical random codes, their database hashes are distinct.
- If a database backup or read-replica is accessed by an adversary, the 6-digit codes cannot be pre-computed without the master HMAC secret.

### 2.3 Single-Use Atomic Consumption
Challenge consumption occurs inside a PostgreSQL transaction:
```typescript
const consumed = await tx
  .update(otpChallenges)
  .set({ consumedAt: new Date() })
  .where(and(eq(otpChallenges.id, challenge.id), isNull(otpChallenges.consumedAt)))
  .returning({ id: otpChallenges.id });

if (consumed.length === 0) throw new AppError("OTP_EXPIRED");
```
Under high concurrency or race conditions, exactly one transaction can consume the challenge. All concurrent or subsequent attempts receive `OTP_EXPIRED`.

### 2.4 Multi-Tiered Rate Limiting & Cooldowns
Backed by the sliding-window `rate_limits` table:
1. **Resend Cooldown**: 1 request per 60 seconds per phone (`otp:cooldown:${phone}`).
2. **10-Minute Quota**: 3 requests per 10 minutes per phone (`otp:10m:${phone}`).
3. **24-Hour Quota**: 10 requests per 24 hours per phone (`otp:day:${phone}`).
4. **IP Abuse Quota**: 10 requests per 10 minutes per IP (`otp:ip:10m:${ip}`).

### 2.5 Toll Fraud Defense (Destination Filtering)
Moroccan telecoms assign mobile numbers exclusively to the `+212 6` and `+212 7` ranges. `normalizeMoroccanMobile` enforces:
```typescript
const E164_MA_MOBILE = /^\+212[67]\d{8}$/;
```
Any attempt to submit foreign numbers, premium rate numbers, or domestic landlines (`+212 5...`) fails at validation (`422 Unprocessable Entity`), preventing attackers from weaponizing KREDI's SMS gateway against foreign premium routes.

---

## 3. Webhook Cryptographic Verification

`POST /api/webhooks/sms` enforces provider-aware signature checks:

```typescript
// Infobip / KREDI SHA-256 HMAC:
const want = createHmac("sha256", secret).update(rawBody).digest();
const sig = Buffer.from(header, "hex");
if (!timingSafeEqual(sig, want)) return 403;

// Twilio SHA-1 HMAC:
const wantTwilio = createHmac("sha1", authToken).update(url + sortedParams).digest("base64");
if (!timingSafeEqual(Buffer.from(header), Buffer.from(wantTwilio))) return 403;
```
Constant-time comparison (`timingSafeEqual`) eliminates side-channel timing attacks.

---

## 4. Verification Evidence & Test Results

The automated security test suite `tests/phase24/sms-verification.test.ts` validated all defensive controls:
- **Lockout at 5 attempts**: Passed (4 attempts decrement `attemptsLeft`, 5th attempt locks with `OTP_LOCKED`).
- **Cooldown enforcement**: Passed (Immediate second request rejected with `RATE_LIMITED`).
- **IP rate limiting**: Passed (11th request from single IP blocked).
- **Emergency kill-switch**: Passed (`SMS_KILL_SWITCH=true` immediately refuses requests with `SMS_UNAVAILABLE`).
- **Webhook forgery rejection**: Passed (Tampered signatures return `403 Forbidden`).
- **Duplicate receipt idempotency**: Passed (Replaying same delivery receipt updates 0 rows and returns `updated: false`).
