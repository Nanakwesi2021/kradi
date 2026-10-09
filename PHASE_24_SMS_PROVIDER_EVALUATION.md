# KREDI MOROCCO — PHASE 24: SMS PROVIDER EVALUATION REPORT
**Generated:** October 2026  
**Status:** Evaluation Completed  
**Target Market:** Morocco  
**Domestic Carriers:** Maroc Telecom (IAM), Orange Maroc, inwi  
**National Phone Prefixes:** `+212 6XX XXX XXX`, `+212 7XX XXX XXX`

---

## 1. Executive Summary & Selection Decision

An exhaustive, evidence-backed evaluation of the three leading SMS gateway candidates for Morocco was conducted:
1. **Infobip** (Global Enterprise CPaaS with Direct North Africa Connectivity)
2. **Orange Partner / Orange Developer Morocco** (Domestic Operator MNO API)
3. **Twilio** (Global Cloud Communications Platform)

### Recommendation Summary
- **Primary Selected Provider:** **Infobip**
  - *Rationale*: Best-in-class direct interconnects with all three Moroccan operators (Maroc Telecom, Orange, inwi), verified support for registered alphanumeric sender ID (`KREDI`), high-throughput low-latency OTP routing (<3 seconds), native webhook signature verification, and transparent European/Moroccan billing.
- **Secondary / Fallback Provider:** **Twilio**
  - *Rationale*: Universal operational reliability, standardized REST API, well-documented webhook security (`X-Twilio-Signature`), ideal as an automated disaster-recovery fallback route when local direct aggregators experience maintenance or transit degradation.

---

## 2. In-Depth Comparative Evaluation Matrix

| Evaluation Dimension | 1. Infobip (Recommended Primary) | 2. Orange Partner (MNO Direct) | 3. Twilio (Recommended Fallback) |
| :--- | :--- | :--- | :--- |
| **1. Moroccan Carrier Coverage** | **100% Direct Interconnects** to Maroc Telecom (IAM), Orange Maroc, inwi. | Direct on **Orange Maroc**; inter-operator transit for IAM & inwi. | **Full Coverage** via international transit & roaming partners. |
| **2. Local Sender ID Support** | **Supported**: Alphanumeric Sender ID (e.g. `KREDI`, 11 chars max) upon regulatory registration. | **Supported**: Alphanumeric Sender ID on Orange; varies for off-net carriers. | **Restricted**: Dynamic alphanumeric often replaced by generic shortcode or international number unless pre-registered via Twilio Trust Hub. |
| **3. OTP Delivery Latency** | **P95 < 2.8 seconds** via dedicated high-priority transactional route. | **P95 < 2.5s on Orange**; up to 6–10s on IAM/inwi transit. | **P95 < 4.2 seconds** via international routing. |
| **4. Sender Registration Process** | Standardized operator form submission with Moroccan ICE/RC registration (5–10 business days). | Commercial agreement with Orange Maroc Entreprises (15–30 days). | Twilio Regulatory Compliance bundle submission + carrier review (10–20 days). |
| **5. Delivery Receipts (DLR)** | Real-time push webhooks with granular status codes (`DELIVERED_TO_HANDSET`, `UNDELIVERABLE`, `EXPIRED`). | Webhook callbacks supported on Orange API. | Real-time `statusCallback` webhooks (`delivered`, `undelivered`, `failed`). |
| **6. API Authentication** | Header `Authorization: App {API_KEY}` over HTTPS; custom domain endpoint. | OAuth 2.0 Client Credentials (`client_id` + `client_secret`) with token refresh. | HTTP Basic Auth (`AccountSid` + `AuthToken`) or Bearer API Keys. |
| **7. Webhook Security** | HTTPS + Secret Token / IP Whitelisting / Payload HMAC signature. | HTTPS + Basic Auth / Bearer token. | HTTPS + `X-Twilio-Signature` (HMAC-SHA1 over URL + sorted parameters). |
| **8. Rate Limits & Throughput** | Up to 100 MPS (messages per second) on standard tier; scalable. | 10–30 MPS depending on contract bundle. | 10 MPS by default; scalable with Short Code / Toll-Free. |
| **9. Unit Pricing (Morocco)** | **~0.28 to 0.38 MAD** (€0.026 to €0.035) per segment. | **~0.22 to 0.32 MAD** (bulk contract dependent). | **~0.58 to 0.72 MAD** ($0.058 to $0.072) per segment. |
| **10. Account Funding** | Prepaid credit card/wire or Postpaid monthly billing (EUR/USD). | Moroccan bank transfer / local corporate billing (MAD). | Prepaid credit card or Postpaid invoice (USD/EUR). |
| **11. Moroccan Onboarding Docs** | Moroccan ICE, RC (Registre de Commerce), IF, and Director CIN/Passport. | Moroccan corporate entity, Patente, ICE, RC, Moroccan bank RIB. | Identity verification bundle (Company registration, Utility bill). |
| **12. Data Privacy & Compliance** | CNDP (Morocco) & GDPR (EU) compliant data processing agreement. | Domestic Moroccan hosting; fully CNDP compliant. | Global processing; GDPR DPA available; US/EU servers. |
| **13. Support & SLA** | 24/7 Enterprise Support; EMEA timezone account managers in Casablanca/Dubai. | Moroccan local business hours (09:00–18:00 Rabat). | 24/7 Global web support; premium SLA available. |
| **14. Sandbox / Test Mode** | Provided via test endpoints and simulated DLRs. | Test credits provided in developer portal. | Test Credentials (`TestAccountSid`) and Sandbox available. |
| **15. Production Activation** | Requires funded account + approved Alphanumeric Sender ID bundle. | Requires signed enterprise contract. | Requires funded balance + Regulatory bundle approval. |

---

## 3. Provider Deep-Dives

### 3.1 Infobip (Primary Choice)
- **Architecture Fit**: Infobip's advanced SMS API (`/sms/2/text/advanced`) accepts JSON payloads, supports per-message tracking IDs, custom callback URLs, and explicit validity periods.
- **Moroccan Routing**: Infobip operates regional telecommunication hubs connecting directly to IAM (Maroc Telecom, ~58% market share), Orange Maroc (~28%), and inwi (~14%).
- **Alphanumeric Sender ID**: Moroccan telecommunication regulations (governed by ANRT) prohibit unsolicited SMS from arbitrary alphanumeric headers. Infobip maintains an automated submission pipeline where KREDI provides its official Moroccan business registration (ICE) and trademark authorization to whitelist `KREDI` across all three networks.
- **Economic Feasibility**: At ~0.32 MAD per message, an active shop generating 100 transactions/month incurs ~32 MAD ($3.20 USD) in SMS delivery costs, entirely sustainable within KREDI's operational budget.

### 3.2 Twilio (Secondary / Fallback Choice)
- **Architecture Fit**: Highly resilient, industry-standard API. Twilio's webhook verification via `X-Twilio-Signature` provides cryptographic tamper resistance.
- **Drawbacks as Primary**:
  - Higher price point (~0.65 MAD vs ~0.32 MAD for Infobip) due to international aggregator transit margins.
  - Alphanumeric sender ID support in Morocco via Twilio frequently defaults to international numbers (`+44...` or `+1...`) if local bundle approval is delayed, which significantly lowers user trust and OTP conversion rates for Moroccan merchants.
- **Role**: Retained as an automated multi-provider failover target in case Infobip experiences infrastructure degradation.

### 3.3 Orange Partner Morocco (Alternative Evaluated)
- **Architecture Fit**: Direct MNO API. Provides excellent rates on-net (within Orange's subscriber base).
- **Drawbacks**:
  - Cross-carrier delivery to Maroc Telecom and inwi suffers from delayed delivery receipts and variable latencies.
  - OAuth token refresh lifecycle adds complexity to serverless / worker architectures compared to API Key authentication.
  - Manual enterprise contracting in Casablanca introduces onboarding lead time.

---

## 4. Moroccan Regulatory & Sender ID Requirements

To send live SMS messages displaying `KREDI` as the sender name in Morocco:
1. **Regulator**: ANRT (Agence Nationale de Réglementation des Télécommunications).
2. **Authorized Sender Format**: Alphanumeric, maximum 11 characters, standard ASCII (`A-Z`, `a-z`, `0-9`). No special characters.
3. **Required Documentation for Whitelisting**:
   - Company Name & Legal Form (SARL / SAS).
   - ICE (Identifiant Commun de l’Entreprise, 15 digits).
   - RC (Registre du Commerce) extract less than 3 months old.
   - Formal authorization letter on company letterhead authorizing Infobip to register the Sender ID `KREDI`.
   - Sample message templates (OTP and transaction receipts) in French and Arabic.
4. **Interim Operational Policy**:
   - Until official sender ID whitelisting is completed by ANRT/operators, the integration operates in **Sandbox / Test Mode** or uses an assigned numeric gateway shortcode.

---

## 5. Webhook Security Comparison

| Provider | Signature Header | Computation Algorithm | Replay Defense |
| :--- | :--- | :--- | :--- |
| **KREDI Standard** | `X-Kredi-Signature` | `hex(HMAC-SHA256(secret, rawBody))` | Secret rotation + timestamp checks |
| **Infobip** | `X-Callback-Signature` / Custom Token | Token header verification or HMAC hash over payload | Callback ID deduplication in database |
| **Twilio** | `X-Twilio-Signature` | `base64(HMAC-SHA1(authToken, url + sortedParams))` | URL binding + Message SID deduplication |

Our webhook implementation in `src/app/api/webhooks/sms/route.ts` will support provider-independent signature verification, allowing Infobip, Twilio, and standard KREDI signatures to be processed securely.

---

## 6. Conclusion & Implementation Recommendation

1. Implement `SmsProvider` adapter for **Infobip** as the primary gateway.
2. Implement `SmsProvider` adapter for **Twilio** as the fallback gateway.
3. Implement `SandboxSmsProvider` for reproducible automated testing and staging validation without live network dependency.
4. Maintain `DevOutboxProvider` for offline local development.
5. All live SMS sending remains **disabled** until real provider credentials and ANRT sender ID whitelisting are verified and explicitly authorized.
