# Data Classification

This document classifies all data elements handled by KREDI according to their sensitivity, defining the baseline access requirements and encryption standards.

## Classification Levels

### 1. PUBLIC (Low Sensitivity)
Information intended for unauthenticated external consumption.
**Controls**: No access controls required.
- Marketing materials
- Public documentation and API specifications

### 2. INTERNAL (Medium Sensitivity)
Business operations data not intended for public release.
**Controls**: Read access limited to authorized KREDI staff.
- Aggregated anonymized metrics
- System architecture details (like this document)
- Application performance monitoring data
- Feature flag status

### 3. CONFIDENTIAL (High Sensitivity)
Merchant and shop operational data.
**Controls**: Read access limited to authenticated Merchant Staff (scoped to their shop) and authorized KREDI Platform Admins.
- Merchant business names and legal entities
- Shop locations and metadata
- Product catalogues
- Unaggregated business analytics
- Subscription billing tiers

### 4. RESTRICTED (Critical Sensitivity / PII)
Personally Identifiable Information (PII) and sensitive identities.
**Controls**: Read access strictly limited to authenticated Merchant Staff (scoped to shop) and strictly audited KREDI Support operations.
- Customer names
- Customer phone numbers
- Staff member names and emails
- Merchant owner identities

### 5. FINANCIAL (Critical Sensitivity)
Immutable financial ledger data.
**Controls**: Strict append-only constraints where possible. Read access strictly limited to authenticated Merchant Staff (scoped to shop). No direct update/delete operations allowed via API.
- Customer credit balances
- Ledger transaction records
- Payment receipt records
- Subscription invoices

### 6. AUTHENTICATION_SECRET (Highest Sensitivity)
Credentials and keys used to verify identity or protect data.
**Controls**: Never exposed in plaintext. Hashed/Encrypted at rest. Invisible to KREDI staff. Write-only for users (with replace/revoke functionality).
- User password hashes (Argon2/Bcrypt)
- OTP secrets and tokens
- Session cookies
- Webhook signing secrets (whsec_...)
- API Key hashes
