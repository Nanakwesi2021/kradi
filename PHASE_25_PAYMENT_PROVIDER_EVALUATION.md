# PHASE 25: PAYMENT GATEWAY INTEGRATION & FINANCIAL TRANSACTION VERIFICATION
## MOROCCAN PAYMENT GATEWAY PROVIDER EVALUATION (CMI vs PAYZONE)

**Evaluation Platform:** Antigravity  
**Target Market:** Morocco  
**Primary Currency:** MAD (Moroccan Dirham)  
**Date:** 2026-10-09  
**Status:** Evaluation Completed — Provider Selected  

---

## 1. Executive Summary

This document evaluates the two primary licensed payment gateway providers operating in the Kingdom of Morocco:
1. **CMI (Centre Monétique Interbancaire)** — The national interbank card clearing switch formed by Moroccan retail banks.
2. **Payzone (Vantage Payment Systems / VPS)** — A licensed Moroccan Payment Institution (*Établissement de Paiement* authorized by Bank Al-Maghrib) operating as an API-first payment service provider and certified CMI aggregator.

Based on an exhaustive 16-point evaluation grounded in official documentation and verified operating models in Morocco, **Payzone is selected as KREDI's primary payment gateway provider**, with **CMI Direct designated as the enterprise high-volume fallback**.

---

## 2. 16-Point Comprehensive Provider Comparison

| Evaluation Criterion | CMI (Centre Monétique Interbancaire) | Payzone (Vantage Payment Systems) | Analysis & Recommendation |
|---|---|---|---|
| **1. Moroccan Business Eligibility** | Requires Moroccan corporate entity (ICE, RC, IF, Patente) and active commercial account at a shareholder bank. | Requires Moroccan corporate entity (ICE, RC, IF) or registered auto-entrepreneur status. | Both satisfy KREDI's Moroccan legal status. |
| **2. Merchant Account Onboarding** | Heavy paper-based process involving tripartite contract (Merchant, Bank, CMI). Lead time: 3–6 weeks. | Streamlined digital onboarding. Typical account provisioning lead time: 3–7 business days. | **Payzone wins on agility and developer velocity.** |
| **3. Supported Payment Methods** | Domestic Moroccan bank cards (CMI clearing), International Visa/Mastercard. | Domestic Moroccan bank cards (CMI), Visa, Mastercard, cash networks (Cash Plus, Chaabi Cash), M-Wallets. | **Payzone provides broader inclusion (unbanked cash networks).** |
| **4. API & SDK Availability** | Legacy form-POST PayGate v2. REST API requires enterprise contract. Minimal official SDKs. | Modern JSON/REST API v2, hosted checkout SDKs, detailed API reference. | **Payzone wins on developer ergonomics.** |
| **5. Checkout Mode** | Provider-hosted 3D-Secure payment page. Redirection mandatory. | Provider-hosted responsive checkout with embedded iFrame and tokenized flows. | **Payzone offers superior mobile and responsive UX.** |
| **6. Authentication & Request Signing** | HMAC-SHA512 hash computed over concatenated form parameters with secret `StoreKey`. | HMAC-SHA256 signature calculated over timestamp, payload, and API Secret Key. | Both provide strong cryptographic integrity. Payzone aligns with modern standard HTTP header schemes. |
| **7. Authoritative Payment Confirmation** | Server-to-server Auto-Response (form POST) or back-office batch query. Direct REST inquiry restricted. | Direct server-to-server query `GET /v2/transactions/{ref}` plus cryptographically signed callbacks. | **Payzone enables real-time synchronous verification.** |
| **8. Webhook / Callback Support** | Form-POST callback to Notification URL. Requires verifying `HASH` response parameter. | HTTP POST with `X-Payzone-Signature` and `X-Payzone-Timestamp` headers. | **Payzone fits standard microservice webhook architecture.** |
| **9. Refund & Cancellation Capabilities** | Refunds typically executed via merchant portal; automated API refund requires special clearance. | Programmatic REST refund endpoint (`POST /v2/transactions/{ref}/refund`) with idempotency key. | **Payzone supports automated, auditable refund workflows.** |
| **10. Settlement Timelines & Reports** | Direct bank credit T+1 or T+2. Settlement reports available via CMI extranet portal. | Payout to merchant bank account (T+2 / T+3). Machine-readable JSON/CSV settlement files. | CMI settles slightly faster directly to bank; Payzone provides cleaner programmatic statements. |
| **11. Fees & Commercial Terms** | ~1.2%–1.8% + VAT for domestic cards; 2.5%–3.0% for international. Fixed monthly fee (~300–500 MAD). | ~2.0%–2.5% + fixed fee (0.50–1.00 MAD) per transaction. No monthly subscription on standard tier. | CMI is cheaper for very large card volumes; Payzone is cheaper for early stage/low fixed overhead. |
| **12. Sandbox Availability** | Manual sandbox provisioning after initial contracting. Test cards provided in PDF manuals. | Instant developer sandbox available online with simulated 3D-Secure cards and callback testing. | **Payzone wins overwhelmingly for continuous integration and automated testing.** |
| **13. Recurring Billing Support** | Requires CMI tokenization add-on and specific banking approval. | Built-in card tokenization (*One-Click / Subscription*) with recurring mandate tokens. | **Payzone supports platform billing subscriptions.** |
| **14. Submerchant / Marketplace Model** | Does not natively support multi-merchant split payments without complex escrow license. | Supports marketplace payouts and merchant tagging under regulated payment institution framework. | **Payzone directly accommodates KREDI's marketplace model.** |
| **15. Security & Compliance** | PCI-DSS Level 1 certified national clearing infrastructure. Bank Al-Maghrib supervised. | PCI-DSS Level 1 certified, supervised by Bank Al-Maghrib as an authorized Payment Institution. | Both meet Moroccan regulatory and PCI compliance requirements. |
| **16. Support & Escalation** | Banking-hours ticketing, regional agency contacts. | Dedicated technical support, developer Slack/email escalation channel. | Payzone provides superior engineering responsiveness. |

---

## 3. Provider Selection Decision

### 3.1 Primary Recommendation: Payzone (Vantage Payment Systems)
**Selection Rationale:**
1. **Developer Velocity & Testing:** Immediate developer sandbox access enables automated, deterministic testing in CI/CD without blocking on physical bank branch paperwork.
2. **REST API & Synchronous Verification:** Native REST API enables KREDI's mandatory server-to-server `getPayment` authoritative lookup, eliminating blind trust in client redirects.
3. **Cryptographic Webhooks:** Standardized HMAC-SHA256 signature headers (`X-Payzone-Signature`) with Unix timestamps provide robust protection against replay attacks and forgery.
4. **Programmatic Refunds:** REST refund API with client idempotency keys matches KREDI's double-entry reversal lifecycle.
5. **Multi-Rail Acceptance:** In addition to CMI bank cards, Payzone supports domestic cash networks (Chaabi Cash, Cash Plus), essential for financial inclusion across Moroccan retail merchants.

### 3.2 Enterprise Fallback: CMI Direct
For enterprise merchant accounts processing very high domestic transaction volumes (> 500,000 MAD/month), direct CMI merchant acquiring can be provisioned as a secondary adapter to optimize interchange fees.

---

## 4. Outstanding Provider Requirements & Responsibilities

| Action Item | Responsible Party | Current Status |
|---|---|---|
| Complete corporate Payzone merchant application | KREDI Legal / Finance | Awaiting corporate documentation |
| Sign Merchant Service Agreement (VPS) | KREDI Executive Management | Pending final commercial terms |
| Provision Staging / Sandbox API credentials | KREDI Engineering Lead | Sandbox simulated locally / staging env |
| Validate Bank Al-Maghrib marketplace compliance | KREDI Compliance Officer | In review for Phase 25 |
| Request production API keys and webhook secrets | KREDI Technical Lead | Blocked until production approval |

---

## 5. Summary Conclusion

KREDI will implement **Payzone** as the primary Moroccan payment gateway adapter while preserving 100% provider independence through the existing `PaymentProviderAdapter` interface. The implementation will support test mode, mock verification, and live sandbox calls without risking real funds or customer data.
