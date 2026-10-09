# PHASE 25: PAYMENT GATEWAY INTEGRATION & FINANCIAL TRANSACTION VERIFICATION
## PAYMENT GATEWAY ARCHITECTURE & SYSTEM DESIGN

**Execution Platform:** Antigravity  
**Target Market:** Morocco  
**Primary Currency:** MAD (Moroccan Dirham)  
**Primary Gateway Provider:** Payzone (Vantage Payment Systems)  
**Enterprise Fallback:** CMI Direct  
**Status:** Canonical System Architecture  

---

## 1. Executive Summary & Topology

KREDI's payment architecture connects Moroccan digital payment methods (domestic CMI interbank debit cards, Visa, Mastercard, and cash agency networks) to KREDI's core financial and commercial domains while strictly preserving financial data integrity.

The integration operates under the principle of **uncompromising domain isolation**:
- The payment gateway processes money externally.
- KREDI Domain C records the verified lifecycle of payment intents and attempts.
- Downstream business effects (customer debt reduction, subscription activation, order fulfillment) execute through authorized domain service calls with unique client operation IDs.
- Direct database writes from gateway callbacks to account balances or credit ledgers are strictly forbidden.

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                           CLIENT / BROWSER INTERACTION                      │
│      1. User requests checkout                                              │
│      2. Server computes payable amount from Domain A / B / D                │
│      3. Client receives Payzone hosted checkout URL & redirects             │
│      4. Client completes 3D-Secure at issuing Moroccan bank                 │
│      5. Client browser returns to returnUrl (UNTRUSTED REDIRECT)            │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       │ (Server-to-Server Async Webhook)
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                       PAYZONE PAYMENT GATEWAY ADAPTER                       │
│    - Verifies HMAC-SHA256 signature in X-Payzone-Signature header           │
│    - Verifies timestamp freshness (replay tolerance: 300s)                  │
│    - Normalizes payload into typed ProviderWebhookEvent                     │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       │ Verified Event Hint
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                     SERVER-SIDE PAYMENT VERIFICATION SERVICE                │
│                         (src/server/domain/payments.ts)                     │
│    - Deduplicates webhook in payment_webhooks table                         │
│    - Executes authoritative GET /v2/transactions/{reference} (getPayment)   │
│    - Asserts status === succeeded, currency === 'MAD', amount matches       │
│    - Advances internal state machine: pending ─▶ succeeded                   │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       │ Atomic Domain Invocation
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                       DOWNSTREAM BUSINESS RECORDING                         │
│    Domain A: recordPayment(..., clientOperationId: payments.id)             │
│              Creates one immutable ledger_transactions row (source: prov)   │
│              Atomically decrements customer_accounts.balance_minor          │
│    Domain B: Activates subscription & issues invoice receipt                │
│    Domain D: Moves marketplace order from pending_payment to paid           │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Interface Contracts & Resilience Wrapping

### 2.1 The Adapter Interface (`PaymentProviderAdapter`)
The core payment domain never consumes provider-specific structures. All gateway providers implement:

```typescript
export interface PaymentProviderAdapter {
  readonly name: string;
  readonly testMode: boolean;
  createPayment(req: CreatePaymentRequest): Promise<{ reference: string; checkoutUrl: string | null; status: ProviderPaymentStatus }>;
  getPayment(reference: string): Promise<ProviderPayment | null>;
  parseWebhook(rawBody: string, headers: Headers, now?: Date): WebhookParse;
  refund?(reference: string, amountMinor: number, idempotencyKey: string): Promise<{ refundReference: string | null; status: "succeeded" | "pending" | "failed" }>;
  getRefund?(refundReference: string): Promise<{ status: "succeeded" | "pending" | "failed"; amountMinor: number } | null>;
  listTransactions?(from: Date, to: Date): Promise<ProviderStatementLine[]>;
  listSettlements?(from: Date, to: Date): Promise<ProviderSettlementReport[]>;
}
```

### 2.2 Fault Tolerance & Circuit Breaker Wrapping
Every network call to Payzone is wrapped in `resilient(adapter)` (`src/integrations/payments/provider.ts`):
- **Timeout:** Hard deadline of 15,000 ms (`withTimeout`).
- **Circuit Breaker:** Circuit opens upon persistent upstream network or HTTP 5xx errors (`withBreaker('payments:payzone')`).
- **Non-Fatal Uncertainty:** A timeout or open circuit is logged as an internal error. It **never** causes the payment to be marked `failed` in KREDI; the payment remains `pending` / `processing` and is safely resolved via a subsequent webhook or pull-verification sweep.

---

## 3. Payment Lifecycle & State Machine

The server enforces an explicit transition graph. Direct transitions across illegal states are rejected by `canTransitionPayment`:

```text
initiated ───▶ pending ───▶ processing ───▶ succeeded ───▶ refunded
    │            │             │
    └────────────┴─────────────┴───▶ failed | cancelled | expired ───▶ pending (retry attempt)
expired ───▶ succeeded (permitted ONLY if provider confirms late capture)
```

### State Definitions
| State | Meaning |
|---|---|
| `initiated` | Payment row inserted; provider session creation in progress. |
| `pending` | Checkout session created; hosted URL returned to customer; awaiting 3D-Secure. |
| `processing` | Customer entered card details; bank authentication underway. |
| `succeeded` | Authoritative provider confirmation verified; ledger effect posted. |
| `failed` | Payment rejected by provider, bank, or fraud engine. |
| `cancelled` | Customer abandoned session or cancelled at gateway. |
| `expired` | Checkout TTL elapsed (30 minutes) without capture. |
| `refunded` | Approved refund confirmed by provider; linked ledger reversal posted. |

---

## 4. Checkout Initiation & Server-Side Amount Authority

1. **Amount Calculation:** The client never specifies the payable amount in isolation. The server re-reads `customer_accounts.balance_minor` and caps the repayment at `input.amountMinor <= account.balanceMinor`.
2. **Currency Validation:** Currency is strictly validated as `"MAD"`. Any other currency code is rejected immediately with validation errors.
3. **Session TTL:** Checkout sessions are initialized with an expiration timestamp (`Date.now() + 30 * 60_000`).
4. **Idempotency Key:** The client provides an `idempotencyKey`. A repeated request with the same key returns the existing payment session without initiating duplicate provider sessions.

---

## 5. Authoritative Verification vs Client Hints

```text
Client Redirect URL: /checkout/success?status=success  (UNTRUSTED HINT)
               │
               ▼
Server rejects client assertion ──▶ Calls provider.getPayment(providerReference)
                                                 │
                                                 ▼
               ┌─────────────────────────────────┴─────────────────────────────────┐
               │                                                                   │
    Provider confirms SUCCEEDED                                         Provider says PENDING / FAILED
               │                                                                   │
               ▼                                                                   ▼
    Advance to succeeded                                                Preserve true provider state
    Execute recordPayment()                                             Flag client tampering if mismatched
```

Client redirects and browser queries are treated strictly as navigation hints. KREDI **never** promotes a payment to `succeeded` without verified cryptographic webhook evidence or direct server-to-server query verification.

---

## 6. Environment Configuration

```bash
# Gateway Selection
PAYMENT_PROVIDER="payzone"

# Payzone Credentials
PAYZONE_MERCHANT_ID="KREDI_MA_001"
PAYZONE_SECRET_KEY="<vault-injected-secret-key>"
PAYZONE_WEBHOOK_SECRET="<vault-injected-webhook-secret>"
PAYZONE_BASE_URL="https://sandbox-gateway.payzone.ma"
PAYZONE_TEST_MODE="true"

# Resilience
KREDI_PROVIDER_TIMEOUT_MS=15000
APP_URL="https://app.kredi.ma"
```
