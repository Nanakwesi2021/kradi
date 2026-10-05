# KREDI Morocco — Marketing Consent & Customer Privacy (Phase 11)

## 1. Statutory Distinction: Service Notifications vs. Marketing Communications (§23, §37)

Moroccan Law 09-08 (protection of individuals with regard to the processing of personal data) and international data protection standards require strict separation between:

1. **Mandatory Service Notifications**:
   - Security verification (OTP codes)
   - Account login and step-up confirmations
   - Immutable financial transaction receipts (credits, repayments, reversals)
   - Overdue payment reminders and quiet-hours balance updates
   - **Status**: Essential for contract performance and financial integrity. **Cannot be opted out of without account closure.**

2. **Marketing Communications**:
   - Commercial subscription discounts and promotions
   - Educational product tips and webinars
   - Referral contests and premium tier feature updates
   - **Status**: **Strict Opt-In (`marketing_consents` table)**. Requires explicit user consent per channel (SMS, WhatsApp, Email, Push) and topic.

---

## 2. Consent Data Model & Invariant Enforcement

```sql
CREATE TABLE "marketing_consents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "channel" text NOT NULL, -- sms | whatsapp | email | push
  "consent_type" text NOT NULL, -- marketing_announcements | product_tips | promotional_offers
  "is_opted_in" boolean DEFAULT false NOT NULL,
  "opted_in_at" timestamp with time zone,
  "opted_out_at" timestamp with time zone,
  "source" text DEFAULT 'user_settings' NOT NULL,
  "ip_address" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "marketing_consents_user_channel_type_uq" ON "marketing_consents" ("user_id", "channel", "consent_type");
```

### Invariant Guarantees (§37, §61, §62):
- Default state for any marketing communication is **unconsented (`false`)**.
- Opting out of marketing **never suppresses receipt delivery, fraud alerts, or critical system incident notifications**.
- Audit logging records every consent change via `writeAudit("growth.marketing_consent_updated")`.
