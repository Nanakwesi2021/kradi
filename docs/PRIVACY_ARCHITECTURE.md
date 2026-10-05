# Privacy Architecture

This document outlines KREDI's privacy framework, focusing on data minimization, purpose limitation, and tenant isolation.

## 1. Data Collection & Minimization
KREDI strictly limits data collection to what is required for the application to function:
- **Merchants**: Name, business details, authentication credentials.
- **Customers**: Name, phone number (used solely for identification and transaction notification).
- **No Marketing Tracking**: KREDI does not bundle third-party ad-trackers (e.g., Facebook Pixel, Google Ads) into the merchant dashboard. 

## 2. Data Usage & Processing
- Customer data belongs to the **Merchant**. KREDI acts as the data processor.
- KREDI does not cross-pollinate customer data between merchants. A customer existing in Shop A is completely isolated from Shop B.
- Notifications (SMS/WhatsApp) are explicitly transactional (credit recorded, payment received).

## 3. Tenant Isolation
- **Logical Isolation**: All database queries MUST include a `merchant_id` filter.
- **API Boundaries**: The `requireMerchant()` middleware guarantees that the active context is definitively bound to a single merchant.

## 4. Privacy Rights Workflow
As a processor, KREDI provides tooling for Merchants to fulfill data subject requests:
- **Access & Export**: Merchants can export customer ledger histories.
- **Correction**: Merchants can update customer names and phone numbers.
- **Deletion**: Hard deletion of customers is prohibited if they have an active financial ledger (to maintain double-entry accounting integrity). Instead, the customer record is scrubbed/anonymized (PII removed, marked as 'Deleted User') while preserving the anonymous ledger entries.
