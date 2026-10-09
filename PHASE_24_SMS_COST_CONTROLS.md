# KREDI MOROCCO — PHASE 24: SMS COST CONTROLS & ECONOMIC MODEL
**Generated:** October 2026  
**Status:** Validated  
**Primary Currency:** MAD (Moroccan Dirham)  
**Target Unit Cost:** < 0.35 MAD per delivered transactional message  

---

## 1. Economic Model & Unit Economics

SMS dispatch represents a variable direct operating expense (COGS). Controlling unit costs and preventing runaway loops is essential for KREDI's long-term unit economics.

### 1.1 Carrier Unit Pricing Benchmark (Morocco)

| Provider | Currency | Cost per Segment | Cost in MAD (approx.) | Typical Monthly Budget (100k SMS) |
| :--- | :--- | :--- | :--- | :--- |
| **Infobip** (Direct Primary) | EUR | €0.028 – €0.032 | **0.30 – 0.35 MAD** | **30,000 – 35,000 MAD** |
| **Twilio** (Fallback) | USD | $0.058 – $0.065 | **0.58 – 0.65 MAD** | **58,000 – 65,000 MAD** |
| **Local Bulk Aggregator** | MAD | 0.20 – 0.25 MAD | **0.20 – 0.25 MAD** | **20,000 – 25,000 MAD** |

*Economic Advantage*: Utilizing Infobip over Twilio saves approximately **300 MAD per 1,000 messages** (~48% cost reduction).

---

## 2. Technical Cost Optimization Strategies

KREDI’s notification engine implements four key architectural optimizations that systematically reduce carrier billing:

### Strategy 1: UCS-2 vs GSM-7 Template Engineering
- **Arabic OTP**: Tuned to **61 characters** (`الكود ديالك ف KREDI: {{code}}...`). Because this is under the 70-character single-message ceiling for UCS-2, each Arabic login costs **exactly 1 segment**.
- **French Optimization Finding**: The existing French template contains `"même"` with circumflex `ê`, forcing UCS-2 (78 chars -> 2 segments). Replacing `"même"` with standard `"meme"` reduces French OTP delivery from 2 segments to 1 segment, saving **50%** per French OTP dispatch.

### Strategy 2: Single-Message Piggybacking
- When a credit transaction causes a customer to reach their credit limit, KREDI appends the alert text (`"You have reached your limit of..."`) into the credit notification rather than dispatching a second standalone SMS.
- *Saving*: Eliminates 100% of second-message charges on limit breaches.

### Strategy 3: Global Customer Opt-Out (`customers.sms_opt_out`)
- When a customer opts out via their profile (`/c/profile`), the notification worker automatically skips dispatch (`status = skipped`, `lastError = opted_out`).
- Zero API calls are made to the SMS gateway for opted-out recipients.

### Strategy 4: Partner Sandbox & Sandbox Shops
- Pilot partner shops and sandbox testing shops (`shops.is_sandbox = true`) have their notifications automatically skipped (`lastError = sandbox_shop`). Real SMS messages are never sent to dummy pilot numbers.

---

## 3. Abuse Defense & Volume Ceilings

To protect against automated billing attacks (toll fraud and bot loops), KREDI enforces hard rate limits:

```
+-------------------------------------------------------------------------+
|                        ABUSE & COST THRESHOLDS                          |
+------------------------------------+------------------------------------+
| Control Metric                     | Threshold Enforced                 |
+------------------------------------+------------------------------------+
| Per-Phone Resend Cooldown          | 60 seconds (1 request max)         |
| Per-Phone Short Quota              | 3 requests per 10 minutes          |
| Per-Phone Daily Quota              | 10 requests per 24 hours           |
| Per-IP Flood Quota                 | 10 requests per 10 minutes         |
| Verification Attempt Lockout       | 5 failed attempts per challenge    |
| Global Daily Safety Cap (Staging)  | 500 SMS / day (configurable)       |
| Emergency Kill-Switch              | SMS_KILL_SWITCH=true               |
+------------------------------------+------------------------------------+
```

### Emergency Kill-Switch Behavior
If unusual billing anomalies or attacks are detected:
- Setting `SMS_KILL_SWITCH=true` in the environment immediately halts all gateway requests.
- All subsequent OTP requests fail gracefully with `SMS_UNAVAILABLE`.
- Financial ledger transactions continue operating with 100% integrity.
