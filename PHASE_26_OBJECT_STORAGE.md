# PHASE 26: PRODUCTION INFRASTRUCTURE & ENVIRONMENT CONFIGURATION
## OBJECT STORAGE ARCHITECTURE & ACCESS CONTROL SPECIFICATION

**Target Provider:** Cloudflare R2 (S3-Compatible Protocol)  
**Target Market:** Morocco  
**Bucket Name:** `kredi-production-storage` (Private by default)  
**Status:** Canonical Storage Standard  

---

## 1. Provider Evaluation: Cloudflare R2 vs AWS S3

| Evaluation Criterion | AWS S3 (Standard) | Cloudflare R2 | Decision Advantage |
|---|---|---|---|
| **Egress Bandwidth Pricing** | $0.09 / GB (substantially adds up for image serving) | **$0.00 / GB (Zero egress fees worldwide)** | **Cloudflare R2** |
| **API Compatibility** | Native S3 API | Full S3-compatible API (SigV4 presigning) | Equivalent |
| **Storage Pricing** | $0.023 / GB / month | $0.015 / GB / month | **Cloudflare R2 (35% cheaper)** |
| **Global Edge Caching** | Requires AWS CloudFront configuration | Built-in Cloudflare global Anycast CDN | **Cloudflare R2** |
| **Morocco Latency** | Depends on region (e.g. eu-west-3 Paris) | Cloudflare Casablanca edge PoP routing | **Cloudflare R2 (faster edge response)** |

**Decision:** **Cloudflare R2** is selected as KREDI's primary object storage infrastructure.

---

## 2. Supported Scopes & Quota Boundaries

| Scope Identifier | Target Content | Permitted MIME Types | Max File Size | Target Directory Structure |
|---|---|---|---|---|
| `merchant_logo` | Shop storefront logo | `image/png, image/jpeg, image/webp` | 5 MB | `{tenantId}/merchant_logo/{token}.{ext}` |
| `product_image` | Catalog product photo | `image/png, image/jpeg, image/webp` | 5 MB | `{tenantId}/product_image/{token}.{ext}` |
| `kyc_document` | Business ICE/RC document | `application/pdf, image/jpeg, image/png` | 10 MB | `{tenantId}/kyc_document/{token}.{ext}` |
| `receipt_attachment` | Proof of payment/bill | `application/pdf, image/jpeg, image/png` | 10 MB | `{tenantId}/receipt_attachment/{token}.{ext}` |
| `data_export` | Shop transaction export | `text/csv` | 25 MB | `{tenantId}/data_export/{token}.{ext}` |

---

## 3. Security Perimeters & Invariants

### 3.1 Strict Private-by-Default Bucket
- The R2 bucket is configured with **zero public bucket access**.
- Direct unauthenticated URL access (`https://pub-xxx.r2.dev/...`) is strictly disabled.
- Every read and write requires a time-limited AWS SigV4 presigned URL generated on the server.

### 3.2 Tenant Isolation & Path Sandboxing
To eliminate cross-tenant data leaks and Path Traversal attacks:
1. Every object key is prepended with the authoritative `tenantId` (e.g. `shop_id` or `merchant_id`).
2. The server generates randomized, cryptographically unguessable tokens (`randomToken(16)`) instead of using client-supplied filenames:
   $$\text{Key} = \text{tenantId} \mathbin{/} \text{scope} \mathbin{/} \text{randomToken(16)} \mathbin{.} \text{ext}$$
3. Client filenames (e.g. `invoice_2026.pdf` or `../../../etc/passwd`) are discarded.
4. During download or deletion requests, [`src/integrations/storage/`](file:///Users/barnabaseshun/Documents/Kredi/src/integrations/storage/) strictly asserts:
   ```typescript
   if (!objectKey.startsWith(`${tenantId}/`)) {
     throw new Error("Access denied: object key does not belong to the requested tenant");
   }
   ```

### 3.3 Presigned URL Expiration
- **Presigned Upload URLs:** Expire strictly after **15 minutes** (900 seconds).
- **Presigned Download URLs:** Expire strictly after **15 minutes** (900 seconds).
- URLs include `X-Amz-Signature`, `X-Amz-Algorithm=AWS4-HMAC-SHA256`, and `X-Amz-Expires=900`.

---

## 4. Lifecycle & Retention Policies

1. **Temporary Upload Cleanup:** Objects in the `temp_uploads/` scope older than 24 hours without database confirmation are purged automatically via an R2 Lifecycle Rule.
2. **Data Exports (`data_export`):** Retained for 7 days; auto-deleted on Day 8.
3. **Audit Documents (`kyc_document`):** Retained for 10 years in compliance with Moroccan commercial code (*Code de Commerce marocain*).
