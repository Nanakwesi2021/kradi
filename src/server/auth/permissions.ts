/**
 * Role model (Phase 1 spec §4.3).
 *
 * Platform roles: MERCHANT_OWNER, SHOP_MANAGER, STAFF are shop-scoped staff
 * roles; CUSTOMER is derived from a verified phone that matches a customer
 * record; PLATFORM_ADMIN is a user flag with no access to shop data by
 * default (master spec §3.4).
 */
export type StaffRole = "owner" | "manager" | "staff";
export type PlatformRole = "MERCHANT_OWNER" | "SHOP_MANAGER" | "STAFF" | "CUSTOMER" | "PLATFORM_ADMIN";

export const STAFF_ROLE_TO_PLATFORM: Record<StaffRole, PlatformRole> = {
  owner: "MERCHANT_OWNER",
  manager: "SHOP_MANAGER",
  staff: "STAFF",
};

export type Permission =
  | "sale.create"
  | "credit.create"
  | "payment.record"
  | "customer.create"
  | "customer.read"
  | "customer.update"
  | "credit.overLimit"
  | "limit.change"
  | "tx.reverse"
  | "totals.read"
  | "reports.read"
  | "reminder.send"
  | "qr.scan"
  | "payment.refund"
  | "staff.manage"
  | "shop.settings"
  | "integrations.manage"
  // Phase 20 commerce (docs/COMMERCE_DOMAIN_ARCHITECTURE.md §permissions)
  | "catalog.read"
  | "catalog.manage"
  | "inventory.read"
  | "inventory.count"
  | "inventory.adjust"
  | "inventory.transfer"
  | "sale.return"
  | "sale.discount"
  | "cash.operate"
  | "cash.review"
  | "purchase.create"
  | "purchase.approve"
  | "purchase.receive"
  | "order.manage"
  | "crm.notes"
  | "automation.manage"
  // Phase 21 marketplace
  | "marketplace.browse"
  | "marketplace.quote"
  | "marketplace.order"
  | "marketplace.review"
  | "marketplace.manage";

const STAFF: Permission[] = [
  "sale.create",
  "credit.create",
  "payment.record",
  "customer.create",
  "customer.read",
  "reminder.send",
  "qr.scan",
  // Phase 20: a cashier sells, counts, receives deliveries and keeps notes; nothing that changes value without a sale.
  "catalog.read",
  "inventory.read",
  "inventory.count",
  "cash.operate",
  "purchase.receive",
  "order.manage",
  "crm.notes",
  // Phase 21: browsing catalog & providers
  "marketplace.browse",
];
const MANAGER: Permission[] = [
  ...STAFF,
  "customer.update",
  "credit.overLimit",
  "limit.change",
  "tx.reverse",
  "totals.read",
  "reports.read",
  "catalog.manage",
  "inventory.adjust",
  "inventory.transfer",
  "sale.return",
  "sale.discount",
  "cash.review",
  "purchase.create",
  // Phase 21: request quotes, place orders, leave reviews
  "marketplace.quote",
  "marketplace.order",
  "marketplace.review",
];
const OWNER: Permission[] = [
  ...MANAGER,
  "payment.refund",
  "staff.manage",
  "shop.settings",
  "integrations.manage",
  "purchase.approve",
  "automation.manage",
  // Phase 21: manage provider settings, commissions, integrations
  "marketplace.manage",
];

const MATRIX: Record<StaffRole, ReadonlySet<Permission>> = {
  staff: new Set(STAFF),
  manager: new Set(MANAGER),
  owner: new Set(OWNER),
};

export function can(role: StaffRole, permission: Permission): boolean {
  return MATRIX[role].has(permission);
}
