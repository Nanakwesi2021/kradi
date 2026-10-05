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
  | "integrations.manage";

const STAFF: Permission[] = [
  "sale.create",
  "credit.create",
  "payment.record",
  "customer.create",
  "customer.read",
  "reminder.send",
  "qr.scan",
];
const MANAGER: Permission[] = [...STAFF, "customer.update", "credit.overLimit", "limit.change", "tx.reverse", "totals.read", "reports.read"];
const OWNER: Permission[] = [...MANAGER, "payment.refund", "staff.manage", "shop.settings", "integrations.manage"];

const MATRIX: Record<StaffRole, ReadonlySet<Permission>> = {
  staff: new Set(STAFF),
  manager: new Set(MANAGER),
  owner: new Set(OWNER),
};

export function can(role: StaffRole, permission: Permission): boolean {
  return MATRIX[role].has(permission);
}
