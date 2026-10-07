import "server-only";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import type { Actor } from "../auth/context";
import { authorizeAdmin } from "../admin/core";
import { inventoryReconciliation } from "./inventory";

/**
 * Platform view of commerce (Phase 20 §90–§91). Read-only, aggregate, and
 * operational: adoption, failures and exceptions to investigate. No customer,
 * sale line, price or balance is returned, and nothing here can change a
 * record: support uses the merchant's own audited workflows.
 */
const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

export async function commerceOverview(db: Db, actor: Actor) {
  await authorizeAdmin(db, actor, "commerce.view");
  const [adoption] = rows<Record<string, number>>(
    await db.execute(sql`
      select
        count(distinct merchant_id) filter (where status = 'active')::int as "activeMerchants",
        count(*) filter (where status = 'active' and feature = 'pos')::int as pos,
        count(*) filter (where status = 'active' and feature = 'inventory')::int as inventory,
        count(*) filter (where status = 'active' and feature = 'procurement')::int as procurement,
        count(*) filter (where status = 'active' and feature = 'orders')::int as orders,
        count(*) filter (where status = 'active' and feature = 'automation')::int as automation,
        count(*) filter (where status = 'active' and feature = 'cash')::int as cash,
        count(*) filter (where status = 'active' and feature = 'crm')::int as crm
      from commerce_activations`),
  );
  const [activity] = rows<Record<string, number>>(
    await db.execute(sql`
      select
        (select count(*) from sales where created_at > now() - interval '24 hours' and status <> 'draft')::int as "sales24h",
        (select count(*) from sales where created_at > now() - interval '24 hours' and source = 'offline_sync')::int as "offlineSales24h",
        (select count(*) from sale_returns where created_at > now() - interval '24 hours')::int as "returns24h",
        (select count(*) from audit_logs where action = 'commerce.sale_rejected' and created_at > now() - interval '24 hours')::int as "rejectedSales24h"`),
  );
  const [exceptions] = rows<Record<string, number>>(
    await db.execute(sql`
      select
        (select count(*) from stock_levels where on_hand_milli < 0)::int as "negativeStockLines",
        (select count(*) from stock_transfers where discrepancy)::int as "transferDiscrepancies",
        (select count(*) from stock_counts where status = 'submitted')::int as "countsAwaitingReview",
        (select count(*) from cash_sessions where review_status = 'required')::int as "cashVariancesToReview",
        (select count(*) from commerce_tasks where title = 'offline_price_difference' and status = 'open')::int as "offlinePriceDifferences",
        (select count(*) from commerce_imports where status = 'failed')::int as "failedImports",
        (select count(*) from purchase_orders where status = 'submitted' and approval_required and updated_at < now() - interval '7 days')::int as "staleApprovals"`),
  );
  const failedAutomations = rows<{ id: string; shopId: string; trigger: string; action: string; failures: number; updatedAt: string }>(
    await db.execute(sql`select id, shop_id as "shopId", trigger, action, consecutive_failures as failures, updated_at as "updatedAt" from automations where status = 'failed' order by updated_at desc limit 50`),
  );
  const automationRuns24h = rows<{ status: string; n: number }>(await db.execute(sql`select status, count(*)::int n from automation_runs where created_at > now() - interval '24 hours' group by status order by status`));
  return { adoption, activity, exceptions, failedAutomations, automationRuns24h, generatedAt: new Date().toISOString() };
}

/** Inventory reconciliation for one organization, for an investigation (counts and ids only). */
export async function adminInventoryCheck(db: Db, actor: Actor, merchantId: string) {
  await authorizeAdmin(db, actor, "commerce.view", { entityType: "merchant", entityId: merchantId });
  const findings = await inventoryReconciliation(db, { merchantId });
  return { merchantId, findings, checkedAt: new Date().toISOString() };
}
