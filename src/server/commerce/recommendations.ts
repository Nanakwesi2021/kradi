import "server-only";
import { sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { commerceTasks } from "../db/schema";
import { requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { requireFeature } from "./config";
import { shopLocation } from "./inventory";
import { DISCRETE_UNITS, MILLI } from "./money";

/**
 * Reorder suggestions and demand estimates (Phase 20 §48–§50, §92–§93).
 * Estimator `reorder-estimate/1`: deterministic, explainable, no learned model.
 *
 *   daily demand   = units sold (SALE − RETURN) over the last `window` days ÷ window
 *   days of cover  = available ÷ daily demand
 *   suggest when   days of cover ≤ supplier lead time + safety days (7)
 *   quantity       = demand × (lead time + cover target 14 days) − available,
 *                    rounded UP to whole units for discrete products
 *
 * Every output is labelled an ESTIMATE with its basis. With fewer than 3 sale
 * days or 7 days of history the answer is `insufficient_data`, not a guess.
 * Seasonality is NOT modelled (needs a year of history). A suggestion is never
 * an order: `acceptSuggestion` only creates a task for a person to act on
 * through procurement (no automatic spending, §50).
 */
export const ESTIMATOR = "reorder-estimate/1";
const SAFETY_DAYS = 7;
const COVER_TARGET_DAYS = 14;
const DEFAULT_LEAD_DAYS = 3;

export interface ReorderSuggestion {
  productId: string;
  name: string;
  unit: string;
  availableMilli: number;
  dailyDemandMilli: number | null;
  daysOfCover: number | null;
  leadTimeDays: number;
  suggestedQtyMilli: number | null;
  supplier: { id: string; name: string; costMinor: number | null } | null;
  status: "reorder" | "ok" | "insufficient_data";
  label: "estimate";
  basis: string;
}

export async function reorderSuggestions(db: Executor, ctx: MerchantContext, opts: { windowDays?: number; limit?: number } = {}) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.read");
  const window = Math.min(Math.max(opts.windowDays ?? 30, 7), 90);
  const loc = await shopLocation(db, ctx);
  const r = (await db.execute(sql`
    with demand as (
      select product_id,
        -sum(qty_milli) filter (where type in ('SALE','RETURN')) as sold,
        count(distinct date_trunc('day', occurred_at)) filter (where type = 'SALE') as sale_days,
        min(created_at) as first_at
      from inventory_movements
      where location_id = ${loc.id} and created_at >= now() - make_interval(days => ${window})
      group by product_id),
    best as (
      select distinct on (sp.product_id) sp.product_id, s.id supplier_id, s.name supplier_name, sp.cost_minor, coalesce(s.lead_time_days, ${DEFAULT_LEAD_DAYS}) lead
      from supplier_products sp join suppliers s on s.id = sp.supplier_id
      where sp.merchant_id = ${ctx.shop.merchantId} and s.status = 'active'
      order by sp.product_id, sp.cost_minor nulls last)
    select p.id, p.name, p.unit, coalesce(sl.on_hand_milli, 0) - coalesce(sl.reserved_milli, 0) available,
      coalesce(d.sold, 0) sold, coalesce(d.sale_days, 0) sale_days, (select min(created_at) from inventory_movements m where m.location_id = ${loc.id} and m.product_id = p.id) first_at,
      b.supplier_id, b.supplier_name, b.cost_minor, coalesce(b.lead, ${DEFAULT_LEAD_DAYS}) lead
    from products p
    left join stock_levels sl on sl.product_id = p.id and sl.location_id = ${loc.id}
    left join demand d on d.product_id = p.id
    left join best b on b.product_id = p.id
    where p.merchant_id = ${ctx.shop.merchantId} and p.status = 'active' and p.track_stock
    order by p.name_search limit ${Math.min(opts.limit ?? 200, 500)}`)) as unknown as {
    rows: { id: string; name: string; unit: string; available: string; sold: string; sale_days: string; first_at: Date | string | null; supplier_id: string | null; supplier_name: string | null; cost_minor: string | null; lead: number }[];
  };
  const now = Date.now();
  return {
    estimator: ESTIMATOR,
    windowDays: window,
    generatedAt: new Date().toISOString(),
    items: r.rows.map((x): ReorderSuggestion => {
      const available = Number(x.available);
      const sold = Math.max(0, Number(x.sold));
      const historyDays = x.first_at ? (now - new Date(x.first_at).getTime()) / 86_400_000 : 0;
      const days = Math.min(window, Math.max(historyDays, 1));
      const supplier = x.supplier_id ? { id: x.supplier_id, name: x.supplier_name!, costMinor: x.cost_minor === null ? null : Number(x.cost_minor) } : null;
      const base = { productId: x.id, name: x.name, unit: x.unit, availableMilli: available, leadTimeDays: Number(x.lead), supplier, label: "estimate" as const };
      if (Number(x.sale_days) < 3 || historyDays < 7) return { ...base, dailyDemandMilli: null, daysOfCover: null, suggestedQtyMilli: null, status: "insufficient_data", basis: `fewer than 3 sale days or 7 days of history in the last ${window} days` };
      const daily = Math.round(sold / days);
      const cover = daily > 0 ? Math.round((available / daily) * 10) / 10 : null;
      const reorder = daily > 0 && cover !== null && cover <= Number(x.lead) + SAFETY_DAYS;
      let qty = reorder ? Math.max(0, daily * (Number(x.lead) + COVER_TARGET_DAYS) - available) : null;
      if (qty !== null && DISCRETE_UNITS.has(x.unit)) qty = Math.ceil(qty / MILLI) * MILLI;
      return { ...base, dailyDemandMilli: daily, daysOfCover: cover, suggestedQtyMilli: qty, status: reorder ? "reorder" : "ok", basis: `${Math.round(sold / MILLI)} ${x.unit} sold in ${Math.round(days)} days` };
    }),
  };
}

/** Turns a suggestion into a task for a person (procurement). Never an order, never a payment. */
export async function acceptSuggestion(db: Db, ctx: MerchantContext, productId: string) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "purchase.create");
  const s = (await reorderSuggestions(db, ctx)).items.find((i) => i.productId === productId);
  if (!s || s.status !== "reorder") return { created: false as const, reason: s?.status ?? "not_found" };
  const day = new Date().toISOString().slice(0, 10);
  const [t] = await db
    .insert(commerceTasks)
    .values({ shopId: ctx.shop.id, kind: "recommendation", title: "reorder", body: { ...s, estimator: ESTIMATOR }, source: "intelligence", relatedType: "product", relatedId: productId, dedupeKey: `reorder:${productId}:${day}` })
    .onConflictDoNothing()
    .returning();
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.task_resolved", entityType: "product", entityId: productId, requestId: ctx.requestId, metadata: { recommendation: "reorder", suggestedQtyMilli: s.suggestedQtyMilli, estimator: ESTIMATOR } });
  return { created: Boolean(t), task: t ?? null };
}
