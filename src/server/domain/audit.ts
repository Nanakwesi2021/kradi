import "server-only";
import type { Executor } from "../db/client";
import { auditLogs } from "../db/schema";

export type AuditAction =
  | "auth.otp_requested"
  | "finance.fee_schedule_created"
  | "finance.limit_changed"
  | "finance.reconciliation_run"
  | "finance.reconciliation_closed"
  | "finance.exception_created"
  | "finance.exception_status_changed"
  | "finance.settlement_imported"
  | "finance.settlement_status_changed"
  | "finance.adjustment_requested"
  | "finance.adjustment_posted"
  | "finance.adjustment_rejected"
  | "finance.period_closing"
  | "finance.period_closed"
  | "finance.period_reopened"
  | "finance.journal_posted"
  | "finance.journal_reversed"
  | "finance.payment_posting_recovered"
  | "payment.refund_completed"
  | "payment.refund_failed"
  | "admin.correction_recovered"
  | "integration.api_key_created"
  | "integration.api_key_revoked"
  | "integration.webhook_created"
  | "integration.webhook_status_changed"
  | "integration.webhook_delivery_retried"
  | "admin.webhook_delivery_retried"
  | "admin.integrity_run"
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
  | "incident.updated"
  | "admin.cohort_created"
  | "admin.cohort_updated"
  | "admin.cohort_member_added"
  | "admin.cohort_member_removed"
  | "admin.feedback_status_updated"
  // Phase 11: Growth, CRM, Referrals & Experiments
  | "growth.referral_created"
  | "growth.referral_qualified"
  | "growth.referral_rewarded"
  | "growth.referral_rejected"
  | "growth.lifecycle_updated"
  | "growth.crm_task_created"
  | "growth.crm_task_updated"
  | "growth.announcement_created"
  | "growth.announcement_updated"
  | "growth.experiment_created"
  | "growth.experiment_updated"
  | "growth.marketing_consent_updated"
  // Phase 12: Intelligence & automation
  | "intelligence.anomaly_reviewed"
  | "intelligence.reminder_policy_updated"
  | "intelligence.reminder_blocked"
  | "intelligence.automated_reminder_queued"
  | "intelligence.detection_run"
  | "ai.action_proposed"
  // Phase 13: organizations, multi-shop, scope
  | "shop.switched"
  | "sync.shop_mismatch"
  | "org.denied"
  | "org.shop_created"
  | "org.region_created"
  | "org.shop_region_changed"
  | "org.invitation_created"
  | "org.invitation_accepted"
  | "org.invitation_revoked"
  | "org.staff_transferred"
  | "org.staff_offboarded"
  | "org.device_reactivated"
  | "org.report_exported"
  | "admin.subscription_changed"
  | "admin.plan_changed";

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
