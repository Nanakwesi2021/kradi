# Threat Model

**Methodology:** STRIDE (Spoofing, Tampering, Repudiation, Information Disclosure, Denial of Service, Elevation of Privilege)

## 1. Assets
- Customer PII (Names, Phones)
- Financial Ledger (Credit records, Payments)
- Authentication Secrets (Passwords, API Keys, Session Tokens)
- Infrastructure (Database, Next.js Server, Webhooks Engine)

## 2. Threat Actors
- **Unauthenticated Attacker**: Attempting to breach the perimeter or abuse public endpoints.
- **Compromised Merchant/Staff**: Legitimate user attempting to escalate privileges or access data outside their shop scope.
- **Malicious Insider (KREDI)**: Platform administrator attempting to export restricted data or manipulate billing.
- **API/Webhook Abuser**: Integrator attempting to forge events or replay webhooks.

## 3. Threat Scenarios (STRIDE)

### Spoofing (Authentication bypass)
- **Threat**: Attacker steals a session cookie or API key to impersonate a shop owner.
- **Mitigation**: Secure, HttpOnly cookies. API keys hashed in database. Session expiration and explicit revocation capabilities.

### Tampering (Unauthorized data modification)
- **Threat**: Attacker alters a financial transaction amount in the ledger.
- **Mitigation**: Database-level constraints on ledger entries. API layer enforces strict tenant boundaries. Reversal-based correction model (no direct row updates on financials).

### Repudiation (Lack of auditability)
- **Threat**: Administrator modifies a merchant's configuration and denies it.
- **Mitigation**: Centralized audit logging for all critical mutations (API key creation, shop settings changes, staff invites).

### Information Disclosure (Data leakage)
- **Threat**: Cross-shop data leakage via IDOR (Insecure Direct Object Reference) on the `/api/v1/customers` endpoint.
- **Mitigation**: Every API route and Server Action wraps the query with `where(eq(table.merchantId, ctx.shop.merchantId))`.

### Denial of Service
- **Threat**: Attacker floods the webhook endpoints or SMS OTP endpoints.
- **Mitigation**: Rate-limiting on public API and auth endpoints. Webhook delivery uses an exponential backoff queue to prevent self-DDoS.

### Elevation of Privilege
- **Threat**: Staff member (cashier) attempts to generate an API key or change billing.
- **Mitigation**: Strict RBAC checking (`can(ctx.role, 'settings')`) enforced at the server-action and API route level, not just the UI.
