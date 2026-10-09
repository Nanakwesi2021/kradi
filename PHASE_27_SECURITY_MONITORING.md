# KREDI MOROCCO — PHASE 27: SECURITY OBSERVABILITY & INCIDENT DETECTION

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_SECURITY_MONITORING.md`  

---

## 1. Executive Summary & Zero-Trust Security Posture

KREDI Morocco handles multi-tenant financial ledgers and personal identification information under Moroccan data privacy regulations (Law 09-08 / CNDP). The security observability subsystem is engineered to detect unauthorized intrusion, credential attacks, cross-tenant boundary tampering (IDOR), and administrative abuse in real time without creating secondary vulnerabilities through excessive data retention.

---

## 2. Threat Detection Matrix & Automated Containment

| Threat Pattern | Detection Rule & Source | Severity | Automated Containment | Human Operator Action |
| :--- | :--- | :--- | :--- | :--- |
| **OTP Brute-Force Attack** | $> 5$ invalid attempts on single challenge (`src/server/auth/service.ts`) | **High (P2)** | Challenge immediately locked (`OTP_LOCKED`); further attempts rejected. | Review phone hash; alert user of lockout if verified customer. |
| **Distributed Credential Stuffing**| $> 30$ failed logins in 1 hour across platform | **High (P2)** | Cloudflare WAF Managed Challenge triggered on `/api/auth/request-otp`. | Inspect source IP CIDRs; deploy Geo-WAF block on abusive ASNs. |
| **Cross-Tenant IDOR Tampering** | Actor attempts to query/modify data of unassigned shop (`audit.auth_denied`) | **Critical (P1)** | Request rejected (`HTTP 403 Forbidden`); session security flag set. | Immediate security investigation; review potential session hijacking. |
| **Admin Privilege Escalation** | Regular user attempts `/api/admin/*` OR failed step-up $> 3$ times | **Critical (P1)** | Request rejected; session revoked; audit event `admin.denied` logged. | Lock admin account pending voice verification with Head of Security. |
| **Forged Payment Webhook** | Webhook arrives with invalid HMAC signature or stale timestamp $> 300\text{ s}$ | **Critical (P1)** | Request dropped (`HTTP 401 Unauthorized`); IP logged. | Inspect Payzone gateway secret status; investigate IP origin. |
| **Public API Key Abuse** | Request with revoked key OR scope mismatch $> 20$ times in 5 mins | **High (P2)** | Rate-limited (`HTTP 429`); automated circuit tripping on key. | Contact partner developer; rotate API key credentials. |
| **Unusual Data Export Spikes** | Single user requests $> 3$ bulk CSV/PDF exports in 1 hour | **Medium (P3)** | Export queued for rate limiting; security log `export.excessive` emitted. | Review export scope; ensure user is authorized shop owner. |
| **Customer Phone Enumeration** | Single IP requests OTPs for $> 10$ distinct Moroccan numbers in 10 mins | **High (P2)** | IP-level rate limiting triggered (`HTTP 429 Too Many Requests`). | Add IP to Cloudflare WAF blocklist for 24 hours. |

---

## 3. Security Audit Event Schema (`audit_logs`)

All security and administrative events are written to the immutable `audit_logs` table:

```typescript
interface SecurityAuditEvent {
  shopId: string | null;          // Shop ID if tenant-scoped, null if platform-level
  actorUserId: string | null;     // Authenticated user ID (null for pre-auth attempts)
  action: string;                 // Structured action name (e.g. "auth.login_failed")
  entityType: string;             // Target entity (e.g. "phone", "session", "shop")
  entityId: string;               // Target entity ID (hashed phone sha256(phone) for auth)
  requestId: string;              // Correlation request ID
  ipAddress?: string;             // Client IP resolved via CF-Connecting-IP
  metadata?: Record<string, unknown>; // Non-sensitive context (reasons, attempt counts)
  createdAt: Date;                // UTC timestamp
}
```

### 3.1 Data Minimization Principles
- **Phone Number Privacy:** During failed login audits, phone numbers are never stored in cleartext: `entityId: sha256(phone)`. This allows tracking attack frequency against a specific phone while preventing data leakage in audit tables.
- **Payload Stripping:** Request bodies from rejected authentication or webhook requests are never stored in `metadata`. Only error codes and header verification results are recorded.

---

## 4. Administrative Session & Step-Up Security

To prevent administrative account compromise:
1. **Short TTL:** Admin sessions expire after 12 hours regardless of browser cookie persistence.
2. **Step-Up Verification:** High-risk administrative actions (initiating ledger corrections, waiving reconciliation exceptions, rotating secrets, granting admin permissions) require **Step-Up OTP authentication** within the last 15 minutes.
3. **Four-Eyes Waiver Requirement:** No single administrator can waive a financial discrepancy $> 500\text{ MAD}$. A second distinct administrator must approve the waiver in `admin_approvals`.
4. **Denial Alert Hook:** When `evaluateAlerts()` detects $\ge 10$ admin denials or failed step-up attempts in 1 hour, an immediate **Critical (P1)** security alert is dispatched.

---

## 5. Security Log Integrity & Tampering Protection

- **Append-Only Enforcement:** PostgreSQL rules and triggers prevent `UPDATE` or `DELETE` statements on `audit_logs`.
- **WORM Storage Mirroring:** Audit logs are mirrored daily to Write-Once-Read-Many (WORM) Cloudflare R2 object storage with 7-year compliance locking.
- **Separation of Duties:** Application database runtime users have no DDL permissions to alter audit tables or drop constraints.
