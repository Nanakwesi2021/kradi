/**
 * Platform administration roles and permissions (Phase 7 §4–5).
 *
 * There is no unrestricted role. Even the platform owner cannot approve
 * their own financial correction (two people, enforced in the database too),
 * and nobody — whatever the role — can edit a balance, a posted transaction
 * or an audit record: no such operation exists.
 *
 * Shared by server and client (the client only uses it to hide controls;
 * every API checks again).
 */
export const ADMIN_ROLES = [
  "platform_owner",
  "platform_admin",
  "operations_admin",
  "support_admin",
  "finance_admin",
  "security_admin",
  "analytics_admin",
] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_PERMISSIONS = [
  "dashboard.view",
  "health.view",
  "merchant.view",
  "merchant.suspend",
  "merchant.reactivate",
  "shop.view",
  "shop.update",
  "shop.suspend",
  "staff.view",
  "staff.manage",
  "customer.view",
  /** unmasked phone numbers */
  "customer.view_pii",
  "transaction.view",
  "transaction.correct.request",
  "transaction.correct.approve",
  "payment.view",
  "payment.reconcile",
  "ledger.reconcile",
  "notification.view",
  "notification.retry",
  "sync.view",
  "sync.retry",
  "audit.view",
  "security.view",
  "report.view",
  "report.export",
  /** exports that include phone numbers */
  "report.export_pii",
  "configuration.view",
  "configuration.update",
  "flags.update",
  "support.view",
  "support.manage",
  "incident.view",
  "incident.manage",
  "admin.view",
  "admin.manage",
  /** Phase 12: anomaly, churn, operational intelligence (evidence only, never actions on money). */
  "intelligence.view",
  /** Confirm / dismiss / escalate / mark false positive an anomaly. */
  "intelligence.review",
  /** AI usage, cost and provider status. */
  "ai.view",
  /** Phase 18: deploy, shadow, roll back or retire a model version (registry). Step-up. */
  "intelligence.manage",
  /** Phase 19: network overview, partners, memberships, aggregate metrics (never customer relationships). */
  "network.view",
  /** Phase 19: review partners, rotate secrets, suspend or restore partners and memberships. Step-up. */
  "network.manage",
  /** Phase 20: commerce overview — adoption counts, automation failures, inventory and cash exceptions. Read-only; no customer data. */
  "commerce.view",
  /** Phase 13: plans and organization subscriptions (billing authority on the KREDI side). */
  "billing.manage",
  /** Phase 17: financial operations — read payments, settlement, reconciliation, journal, money trace. */
  "finance.view",
  /** Run reconciliation, investigate / resolve exceptions, request adjustments and refunds' review. */
  "finance.reconcile",
  /** Second pair of eyes: approve adjustments and waivers above the thresholds (never one's own request). */
  "finance.approve",
  /** Fee schedules, financial limits, period close. */
  "finance.configure",
  // Phase 21: Marketplace
  "marketplace.view",
  "marketplace.verify",
  "marketplace.manage",
  "marketplace.dispute",
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const VIEW_BASE: AdminPermission[] = ["dashboard.view", "health.view"];

const MATRIX: Record<AdminRole, AdminPermission[]> = {
  /** Appoints admins and changes platform configuration. Not a bypass: same controls as everyone. */
  platform_owner: [...ADMIN_PERMISSIONS],
  /** Runs the platform day to day. No admin management, configuration changes, personal-data exports or corrections. */
  platform_admin: [
    ...VIEW_BASE,
    "network.view",
    "network.manage",
    "commerce.view",
    "marketplace.view",
    "marketplace.verify",
    "marketplace.manage",
    "marketplace.dispute",
    "merchant.view",
    "merchant.suspend",
    "merchant.reactivate",
    "shop.view",
    "shop.update",
    "shop.suspend",
    "staff.view",
    "staff.manage",
    "customer.view",
    "transaction.view",
    "payment.view",
    "notification.view",
    "notification.retry",
    "sync.view",
    "sync.retry",
    "audit.view",
    "security.view",
    "report.view",
    "report.export",
    "configuration.view",
    "support.view",
    "support.manage",
    "incident.view",
    "incident.manage",
    "admin.view",
    "intelligence.view",
    "intelligence.review",
    "ai.view",
  ],
  /** Keeps queues, providers and sync healthy. */
  operations_admin: [
    ...VIEW_BASE,
    "commerce.view",
    "marketplace.view",
    "marketplace.verify",
    "marketplace.manage",
    "marketplace.dispute",
    "merchant.view",
    "shop.view",
    "staff.view",
    "transaction.view",
    "payment.view",
    "notification.view",
    "notification.retry",
    "sync.view",
    "sync.retry",
    "support.view",
    "incident.view",
    "incident.manage",
    "report.view",
    "configuration.view",
    "intelligence.view",
    "intelligence.review",
    "ai.view",
  ],
  /** Answers merchants and customers. Sees masked phone numbers only. */
  support_admin: [
    "dashboard.view",
    "commerce.view",
    "marketplace.view",
    "marketplace.dispute",
    "merchant.view",
    "shop.view",
    "staff.view",
    "customer.view",
    "transaction.view",
    "payment.view",
    "notification.view",
    "notification.retry",
    "sync.view",
    "support.view",
    "support.manage",
    "incident.view",
  ],
  /** Money questions: lookups, reconciliation, corrections (request or approve, never both for one case). */
  finance_admin: [
    "dashboard.view",
    "merchant.view",
    "shop.view",
    "customer.view",
    "transaction.view",
    "transaction.correct.request",
    "transaction.correct.approve",
    "payment.view",
    "payment.reconcile",
    "ledger.reconcile",
    "report.view",
    "report.export",
    "support.view",
    "intelligence.view",
    "intelligence.review",
    "billing.manage",
    "finance.view",
    "finance.reconcile",
    "finance.approve",
    "finance.configure",
  ],
  /** Watches access and abuse; can stop a merchant, cannot touch money. */
  security_admin: [
    ...VIEW_BASE,
    "network.view",
    "network.manage",
    "merchant.view",
    "merchant.suspend",
    "shop.view",
    "shop.suspend",
    "staff.view",
    "staff.manage",
    "sync.view",
    "audit.view",
    "security.view",
    "incident.view",
    "incident.manage",
    "configuration.view",
    "admin.view",
    "intelligence.view",
    "intelligence.review",
    "ai.view",
  ],
  /** Aggregates only: no customer, transaction or audit detail. */
  analytics_admin: [...VIEW_BASE, "report.view", "report.export"],
};

const SETS = Object.fromEntries(ADMIN_ROLES.map((r) => [r, new Set(MATRIX[r])])) as unknown as Record<AdminRole, ReadonlySet<AdminPermission>>;

export function adminCan(role: AdminRole | null | undefined, permission: AdminPermission): boolean {
  return role ? SETS[role].has(permission) : false;
}

export function permissionsOf(role: AdminRole): AdminPermission[] {
  return [...MATRIX[role]];
}

/** Actions that need a fresh proof of phone possession (step-up), §54–55. */
export const STEP_UP: ReadonlySet<AdminPermission> = new Set<AdminPermission>([
  "intelligence.manage",
  "network.manage",
  "merchant.suspend",
  "merchant.reactivate",
  "shop.suspend",
  "staff.manage",
  "transaction.correct.request",
  "transaction.correct.approve",
  "report.export_pii",
  "configuration.update",
  "flags.update",
  "admin.manage",
  "billing.manage",
  "finance.approve",
  "finance.configure",
  "marketplace.verify",
  "marketplace.manage",
]);

/** Admin sessions are shorter than merchant sessions (§54). */
export const ADMIN_SESSION_TTL_MS = 12 * 3_600_000;
/** A step-up proof is valid this long. */
export const STEP_UP_WINDOW_MS = 10 * 60_000;
