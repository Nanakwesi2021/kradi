# Access Review

To maintain the Principle of Least Privilege, KREDI enforces periodic access reviews for all users, integrations, and third-party systems.

## 1. Review Cadence

| Access Type | Frequency | Reviewer |
|---|---|---|
| Platform Administrators | Quarterly | Platform Owner |
| Merchant Staff (Owners) | Bi-Annually | Merchant Owner |
| API Keys | Annually | Merchant Owner |
| Webhooks | Annually | Merchant Owner |
| Service Accounts / Infrastructure | Quarterly | Cloud/SRE Lead |

## 2. Identification of Stale Access
The platform provides mechanisms to identify dormant accounts:
- **Users**: Monitored via the `sessions` table (`reauthenticatedAt`, `createdAt`).
- **API Keys**: Monitored via the `lastUsedAt` column on the `api_keys` table.

## 3. Revocation Procedures
### 3.1 Offboarding Staff
- When a staff member leaves a shop, the Merchant Owner sets their status to `inactive` in `staff_members`.
- The `requireMerchant` check immediately prevents any new API calls or page loads for that user within that shop.

### 3.2 Compromised Sessions
- The `logout` service marks a session's `revokedAt` timestamp.
- The `actorFromToken` function instantly rejects any session where `revokedAt` is present.

### 3.3 API Keys & Webhooks
- API Keys and Webhooks can be rotated or disabled by the Merchant Owner. Status is tracked as `active`, `suspended`, or `revoked`.

## 4. Audit Evidence
All access grants and revocations must generate an entry in the centralized `audit_logs` table (e.g., `auth.login`, `auth.logout`, `authz.denied`, `staff.invited`).
