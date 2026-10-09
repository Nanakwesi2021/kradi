# KREDI MOROCCO — PHASE 26: NETWORK SECURITY, TLS & EDGE TOPOLOGY

**Target Market:** Morocco  
**Production Status:** PLANNING & AUDIT ONLY (Live DNS & Routing modifications PROHIBITED)  
**Document Identifier:** `PHASE_26_NETWORK_SECURITY.md`  

---

## 1. Executive Summary & Zero-Trust Boundary

Network security for KREDI Morocco is established through a defense-in-depth model spanning the Cloudflare Edge, Application Ingress, Private VPC Network, and Database Tier. All client communications are strictly encrypted in transit using TLS 1.3. Direct internet exposure of the database, container internal ports, and background schedulers is prohibited.

> [!CAUTION]
> **Operational Rule:** Antigravity does not possess authorization to alter live public DNS zones or edge certificates. Production DNS modifications require separate explicit approval from the systems administrator. No live DNS or routing changes were executed during this phase.

---

## 2. Domain & DNS Configuration Matrix

### 2.1 Zone Architecture
- **Production Domain:** `kredi.ma` (Apex) & `app.kredi.ma` / `api.kredi.ma`
- **Staging Domain:** `staging.kredi.ma`
- **Merchant Links Domain:** `r.kredi.ma` (Digital receipts / QR redirects)

### 2.2 Recommended DNS Resource Records

| Name | Type | Target / Value | Proxy Status | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `kredi.ma` | `A` / `AAAA` | Cloudflare Anycast IPs | Proxied (Orange Cloud) | Production Apex |
| `app.kredi.ma` | `CNAME` | `kredi.ma` | Proxied | Merchant App portal |
| `staging.kredi.ma` | `A` / `AAAA` | Staging Ingress VIP | Proxied | Isolated Staging environment |
| `r.kredi.ma` | `CNAME` | `kredi.ma` | Proxied | High-throughput receipt redirection |
| `@` | `CAA` | `0 issue "letsencrypt.org"` | N/A | Restrict CA issuance to Let's Encrypt |
| `@` | `CAA` | `0 issue "digicert.com"` | N/A | Cloudflare Universal SSL partner CA |
| `@` | `TXT` | `v=spf1 include:_spf.infobip.com ~all` | N/A | SPF anti-spoofing for transactional emails/SMS |
| `_dmarc` | `TXT` | `v=DMARC1; p=reject; rua=mailto:dmarc@kredi.ma` | N/A | DMARC policy enforcement |

---

## 3. TLS / SSL Encryption Profile

### 3.1 Edge to Client
- **Protocol Minimum:** TLS 1.3 preferred; TLS 1.2 minimum acceptable. TLS 1.0 and 1.1 disabled globally.
- **Cipher Suites:** ECDHE-ECDSA-AES128-GCM-SHA256, ECDHE-RSA-AES128-GCM-SHA256, ECDHE-ECDSA-CHACHA20-POLY1305.
- **HSTS:** Enabled with 2-year duration (`max-age=63072000; includeSubDomains; preload`).
- **HTTP Redirection:** Cloudflare "Always Use HTTPS" (automatic 301 redirect).

### 3.2 Edge to Origin (Full Strict)
- **Encryption Mode:** Cloudflare **Full (Strict)** mode mandatory.
- **Origin Certificate:** Cloudflare Origin CA certificate installed on ingress reverse proxy with 15-year validity, verified by Cloudflare Authenticated Origin Pull (AOP).
- **Self-signed or Plain HTTP Origins:** Strictly rejected. Traffic dropped if origin TLS handshake fails.

---

## 4. HTTP Headers & Browser Security Controls

Verified active in `next.config.ts`:

```typescript
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-XSS-Protection", value: "1; mode=block" },
  {
    key: "Content-Security-Policy",
    value:
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none';",
  },
];
```

---

## 5. Cookie Security & Cross-Site Protections

Verified in `src/server/api/handler.ts`:

### 5.1 Cookie Flags
- **Session Cookie:** `kredi_session`
  - `Path=/`
  - `HttpOnly`: JavaScript cannot inspect or exfiltrate token via XSS.
  - `SameSite=Lax`: Prevents ambient transmission on cross-site sub-resource requests.
  - `Secure`: Injected automatically when `NODE_ENV === "production"`.
  - `Max-Age / Expires`: Strict expiration enforced server-side and browser-side.

### 5.2 CSRF Defense
- Any cookie-authenticated state-changing HTTP request (`POST`, `PUT`, `DELETE`, `PATCH`) must pass origin validation in `sameOrigin(req)`.
- Verified that `x-forwarded-host` or `host` strictly matches `origin` or `referer`.
- External API keys (`Authorization: Bearer kr_live_...`) are exempt from origin validation because browsers do not transmit Bearer credentials ambiently.

---

## 6. Trusted Proxy & Ingress IP Extraction

When running behind Cloudflare and Ingress load balancers:
1. **IP Resolution:** Client IP must be resolved from `CF-Connecting-IP` or `True-Client-IP`, never untrusted `X-Forwarded-For` spoofable by arbitrary clients.
2. **Proxy Header Whitelist:** Reverse proxy configured to discard incoming `CF-Connecting-IP` headers arriving from the public internet; only Cloudflare IP ranges (e.g. `173.245.48.0/20`, `103.21.244.0/22`, etc.) are permitted to supply proxy headers.
3. **Host Header Protection:** Application verifies `x-forwarded-host` against known hostnames (`kredi.ma`, `staging.kredi.ma`, `app.kredi.ma`) to prevent Host Header Poisoning attacks.

---

## 7. Edge Rate Limiting & Web Application Firewall (WAF)

### 7.1 WAF Rulesets (Cloudflare)
1. **Admin Route Lockdown:**
   - Path: `/api/admin/*` and `/admin/*`
   - Policy: Cloudflare Zero Trust (Access) authentication required, or restricted to authorized VPN IP CIDRs.
2. **Internal Jobs Protection:**
   - Path: `/api/internal/jobs/*`
   - Policy: Block all public traffic unless `Authorization: Bearer <KREDI_CRON_SECRET>` is present and originating from registered scheduler egress IP.
3. **Bot Management:**
   - Managed Challenge for automated scraping attempts and known malicious scanners.
4. **Morocco Regional Prioritization:**
   - Rate limit non-Moroccan traffic hitting authentication endpoints (`/api/auth/request-otp`) to mitigate distributed brute-force attacks from foreign botnets.

### 7.2 Rate Limit Thresholds

| Endpoint Scope | Threshold | Window | Action on Exceed |
| :--- | :--- | :--- | :--- |
| `/api/auth/request-otp` | 5 requests per IP / phone | 10 minutes | HTTP 429 Too Many Requests |
| `/api/auth/verify-otp` | 10 attempts per phone | 15 minutes | HTTP 429 + Lockout |
| `/api/v1/*` (Public API) | 60 requests per API Key | 1 minute | HTTP 429 + Retry-After header |
| `/api/health` (Probes) | 120 requests per IP | 1 minute | Allow (orchestrator whitelist) |
| Global Unauthenticated | 300 requests per IP | 1 minute | Cloudflare Managed Challenge |

---

## 8. Database Network Isolation

The managed PostgreSQL cluster is strictly isolated:
- **No Public IP:** `PubliclyAccessible: false`.
- **Private VPC Subnet:** Database instances reside in dedicated private database subnets with no direct route to the Internet Gateway.
- **Security Group Ingress:** Only traffic from the application container security group on TCP port `5432` is accepted.
- **TLS Requirement:** `sslmode=require` (or `verify-full`). Unencrypted plain TCP database connections are rejected by PostgreSQL `pg_hba.conf`.
- **Bastion / Jump Host:** Production database maintenance or emergency queries must use an encrypted WireGuard/Tailscale bastion with multi-factor authentication and session audit logging.
