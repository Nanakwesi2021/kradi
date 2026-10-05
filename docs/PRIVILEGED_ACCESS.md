# Privileged Access

This document dictates how KREDI manages access for users with elevated permissions (Platform Administrators, Support Staff, Operations).

## 1. Role Definitions

### 1.1 Merchant Scope
- **owner**: Full control over a specific merchant and its shops.
- **manager**: Operational control over a shop, excluding billing/staff management.
- **staff**: Restricted access for cashiers (transactions and read-only customer records).

### 1.2 Platform Scope
- **PLATFORM_ADMIN**: KREDI internal employees with broad platform access for support, billing, and system management.

## 2. Admin Impersonation & Support Access
**CRITICAL RULE**: KREDI strictly prohibits "silent impersonation". 
- Administrators **cannot** log in as a merchant without the system recording the action.
- The platform uses a strictly logged support model where actions are taken *on behalf of* the merchant, producing explicit audit trails (`action: "support.performed_action"`).

## 3. Admin Step-Up Authentication
- Administrative sessions are distinct and have significantly shorter TTLs (`ADMIN_SESSION_TTL_MS`).
- High-risk operations (e.g., suspending a merchant, issuing a system refund) require an OTP "step-up" challenge.
- The `verifyStepUp` function refreshes `reauthenticatedAt`, proving recent physical possession of the administrator's phone.

## 4. Emergency "Break-Glass" Access
- In the event of a catastrophic failure or locked-out owner, break-glass database access is required.
- **Control**: Direct database access requires a separate set of credentials that are vaulted and explicitly monitored by cloud infrastructure alerts. Read-only replicas must be used for all ad-hoc querying.
