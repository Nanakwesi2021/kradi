import "server-only";
import { sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { AppError } from "../errors";
import { getSetting } from "../admin/settings";
import { requirePermission, type MerchantContext } from "../auth/context";
import { requireOrgPermission, shopIdsInScope, type OrgContext } from "../org/scope";
import { requireFeature } from "./config";

/**
 * Commerce reports (Phase 20 §51–§53). Every report states its source, scope,
 * period, currency and status. Isolation from transactional work:
 * - the period is bounded (`commerce_report_max_days`, default 92);
 * - each report runs in its own READ ONLY transaction with a 5 s statement
 *   timeout (PostgreSQL), so a slow report fails instead of holding a
 *   connection or blocking POS, ledger, payments or authentication;
 * - result sizes are capped (top 50 products, ≤ 100 shops).
 * Larger, organization-wide history belongs in the existing asynchronous
 * export jobs (admin/exports.ts), not in a request.
 */

export interface Period {
  from: Date;
  to: Date;
}

async function period(db: Executor, q: { from?: string; to?: string }): Promise<Period> {
  const to = q.to ? new Date(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) throw new AppError("VALIDATION", { fields: { from: "invalid_period" } });
  const max = (await getSetting(db, "commerce_report_max_days")) as number;
  if (to.getTime() - from.getTime() > max * 86_400_000) throw new AppError("VALIDATION", { fields: { to: "period_too_long" }, maxDays: max });
  return { from, to };
}

const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

/** READ ONLY + statement timeout, so a report can never write and never run long. */
async function isolated<T>(db: Db, fn: (tx: Executor) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set transaction read only`);
    await tx.execute(sql`set local statement_timeout = '5s'`);
    return fn(tx);
  });
}

function meta(source: string, scope: Record<string, unknown>, p: Period, tz: string) {
  return { source, scope, period: { from: p.from.toISOString(), to: p.to.toISOString(), timezone: tz }, currency: "MAD" as const, status: "final_as_of_generation" as const, generatedAt: new Date().toISOString() };
}

const SOLD = sql`('completed','partially_returned','returned')`;

export async function salesReport(db: Db, ctx: MerchantContext, q: { from?: string; to?: string }) {
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "reports.read");
  const p = await period(db, q);
  const tz = ctx.shop.timezone;
  return isolated(db, async (tx) => {
    const byDay = rows<Record<string, string | number>>(
      await tx.execute(sql`
        select to_char(date_trunc('day', created_at at time zone ${tz}), 'YYYY-MM-DD') as day, count(*)::int as sales,
          sum(subtotal_minor)::bigint as "subtotalMinor", sum(discount_minor)::bigint as "discountMinor", sum(tax_minor)::bigint as "taxMinor",
          sum(total_minor)::bigint as "totalMinor", sum(cash_minor)::bigint as "cashMinor", sum(credit_minor)::bigint as "creditMinor", sum(returned_minor)::bigint as "returnedMinor"
        from sales where shop_id = ${ctx.shop.id} and status in ${SOLD} and created_at >= ${p.from} and created_at < ${p.to}
        group by 1 order by 1`),
    ).map(num);
    const byProduct = rows<Record<string, string | number>>(
      await tx.execute(sql`
        select l.product_id as "productId", min(l.name) as name, sum(l.qty_milli - l.returned_qty_milli)::bigint as "netQtyMilli", sum(l.line_total_minor)::bigint as "revenueMinor", sum(l.discount_minor)::bigint as "discountMinor"
        from sale_lines l join sales s on s.id = l.sale_id
        where s.shop_id = ${ctx.shop.id} and s.status in ${SOLD} and s.created_at >= ${p.from} and s.created_at < ${p.to}
        group by l.product_id order by "revenueMinor" desc limit 50`),
    ).map(num);
    const byStaff = rows<Record<string, string | number>>(
      await tx.execute(sql`
        select s.created_by as "userId", coalesce(min(st.display_name), '—') as name, count(*)::int as sales, sum(s.total_minor)::bigint as "totalMinor"
        from sales s left join staff_members st on st.user_id = s.created_by and st.shop_id = s.shop_id
        where s.shop_id = ${ctx.shop.id} and s.status in ${SOLD} and s.created_at >= ${p.from} and s.created_at < ${p.to}
        group by s.created_by order by "totalMinor" desc limit 50`),
    ).map(num);
    const totals = byDay.reduce((t: Record<string, number>, d) => {
      for (const k of ["sales", "subtotalMinor", "discountMinor", "taxMinor", "totalMinor", "cashMinor", "creditMinor", "returnedMinor"]) t[k] = (t[k] ?? 0) + Number(d[k] ?? 0);
      return t;
    }, {});
    return { ...meta("sales, sale_lines (authoritative commerce records); credit amounts as posted in the ledger", { shopId: ctx.shop.id }, p, tz), totals, byDay, byProduct, byStaff };
  });
}

export async function inventoryReport(db: Db, ctx: MerchantContext) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "reports.read");
  const now = new Date();
  return isolated(db, async (tx) => {
    const byLocation = rows<Record<string, string | number>>(
      await tx.execute(sql`
        select l.id as "locationId", l.name, l.kind, count(sl.product_id)::int as products,
          coalesce(sum(case when p.cost_minor is null then 0 else (sl.on_hand_milli * p.cost_minor + 500) / 1000 end) filter (where sl.on_hand_milli > 0), 0)::bigint as "valueAtCostMinor",
          count(*) filter (where p.cost_minor is null and sl.on_hand_milli > 0)::int as "unvaluedProducts",
          count(*) filter (where sl.on_hand_milli - sl.reserved_milli <= 0)::int as "outOfStock",
          count(*) filter (where p.low_stock_milli is not null and sl.on_hand_milli - sl.reserved_milli <= p.low_stock_milli and sl.on_hand_milli - sl.reserved_milli > 0)::int as "lowStock",
          count(*) filter (where sl.on_hand_milli < 0)::int as "negative"
        from stock_locations l left join stock_levels sl on sl.location_id = l.id left join products p on p.id = sl.product_id
        where l.shop_id = ${ctx.shop.id} group by l.id, l.name, l.kind order by l.kind, l.name`),
    ).map(num);
    return { ...meta("inventory_movements via stock_levels (cache kept by trigger); cost = products.cost_minor", { shopId: ctx.shop.id }, { from: now, to: now }, ctx.shop.timezone), byLocation };
  });
}

export async function procurementReport(db: Db, ctx: MerchantContext, q: { from?: string; to?: string }) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "reports.read");
  const p = await period(db, q);
  return isolated(db, async (tx) => {
    const byStatus = rows<Record<string, string | number>>(await tx.execute(sql`select status, count(*)::int as orders, sum(total_minor)::bigint as "totalMinor" from purchase_orders where shop_id = ${ctx.shop.id} and created_at >= ${p.from} and created_at < ${p.to} group by status order by status`)).map(num);
    const bySupplier = rows<Record<string, string | number>>(
      await tx.execute(sql`
        select s.id as "supplierId", s.name, count(po.id)::int as orders, sum(po.total_minor)::bigint as "orderedMinor",
          count(*) filter (where po.status = 'received')::int as received,
          count(*) filter (where po.status = 'received' and po.expected_at is not null and po.updated_at > po.expected_at)::int as late
        from purchase_orders po join suppliers s on s.id = po.supplier_id
        where po.shop_id = ${ctx.shop.id} and po.created_at >= ${p.from} and po.created_at < ${p.to}
        group by s.id, s.name order by "orderedMinor" desc limit 50`),
    ).map(num);
    return { ...meta("purchase_orders, purchase_receipts (supplier money is a status, not a payment)", { shopId: ctx.shop.id }, p, ctx.shop.timezone), byStatus, bySupplier };
  });
}

/** Organization: shop performance across the caller's scope (Phase 13 org roles; regional managers see their region). */
export async function organizationCommerceReport(db: Db, ctx: OrgContext, q: { from?: string; to?: string; regionId?: string }) {
  await requireOrgPermission(db, ctx, "org.reports");
  const p = await period(db, q);
  const ids = (await shopIdsInScope(db, ctx, { regionId: q.regionId })).slice(0, 100);
  if (!ids.length) return { ...meta("sales", { merchantId: ctx.merchantId, shops: 0 }, p, "Africa/Casablanca"), shops: [] };
  return isolated(db, async (tx) => {
    const shopsRows = rows<Record<string, string | number>>(
      await tx.execute(sql`
        select sh.id as "shopId", sh.name, count(s.id)::int as sales, coalesce(sum(s.total_minor), 0)::bigint as "totalMinor",
          coalesce(sum(s.cash_minor), 0)::bigint as "cashMinor", coalesce(sum(s.credit_minor), 0)::bigint as "creditMinor", coalesce(sum(s.returned_minor), 0)::bigint as "returnedMinor"
        from shops sh left join sales s on s.shop_id = sh.id and s.status in ${SOLD} and s.created_at >= ${p.from} and s.created_at < ${p.to}
        where sh.id in ${sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`}
        group by sh.id, sh.name order by "totalMinor" desc`),
    ).map(num);
    return { ...meta("sales per shop (commerce records)", { merchantId: ctx.merchantId, shops: ids.length, regionId: q.regionId ?? null }, p, "Africa/Casablanca"), shops: shopsRows };
  });
}

function num(r: Record<string, string | number>) {
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "string" && /^-?\d+$/.test(v) && k !== "day" ? Number(v) : v]));
}
