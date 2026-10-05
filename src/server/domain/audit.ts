import "server-only";
import type { Executor } from "../db/client";
import { auditLogs } from "../db/schema";

export type AuditAction =
  | "auth.otp_requested"
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "authz.denied"
  | "shop.created"
  | "shop.settings_changed"
  | "staff.added"
  | "staff.removed"
  | "customer.created"
  | "customer.updated"
  | "customer.restricted"
  | "customer.reactivated"
  | "customer.preferences_changed"
  | "notification.delivery_receipt"
  | "credit_limit.changed"
  | "credit.posted"
  | "credit.over_limit_override"
  | "payment.recorded"
  | "transaction.reversed"
  | "transaction.rejected"
  | "transaction.replayed"
  | "dispute.status_changed"
  | "admin.reconciliation_run"
  | "admin.lookup"
  | "cash_sale.recorded"
  | "reminder.queued"
  | "qr.issued"
  | "qr.resolved"
  | "qr.rejected"
  | "dispute.opened"
  | "payment.status_changed"
  | "payment.initiated"
  | "payment.webhook_rejected"
  | "payment.needs_review"
  | "payment.refund_requested"
  | "payment.refunded"
  | "payment.reconciliation_run"
  | "notification.retried"
  | "receipt.link_created"
  | "receipt.link_revoked"
  | "receipt.link_accessed"
  // Phase 7: administration. Every admin action and refusal is recorded.
  | "admin.denied"
  | "admin.viewed"
  | "admin.step_up"
  | "admin.step_up_failed"
  | "admin.merchant_status_changed"
  | "admin.shop_status_changed"
  | "admin.shop_updated"
  | "admin.staff_status_changed"
  | "admin.correction_requested"
  | "admin.correction_approved"
  | "admin.correction_rejected"
  | "admin.correction_cancelled"
  | "admin.correction_failed"
  | "admin.sync_retried"
  | "admin.export_requested"
  | "admin.export_downloaded"
  | "admin.role_granted"
  | "admin.role_revoked"
  | "admin.flag_changed"
  | "admin.setting_changed"
  | "support.case_created"
  | "support.case_updated"
  | "incident.created"
  | "incident.updated";

export interface AuditEntry {
  shopId: string | null;
  actorUserId: string | null;
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

/** Append-only: the table rejects UPDATE/DELETE at the database level. */
export async function writeAudit(db: Executor, e: AuditEntry): Promise<void> {
  await db.insert(auditLogs).values({
    shopId: e.shopId,
    actorUserId: e.actorUserId,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    requestId: e.requestId ?? null,
    metadata: e.metadata ?? {},
  });
}
