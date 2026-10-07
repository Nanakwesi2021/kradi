import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, Executor, Tx } from "../db/client";
import { customerAccounts, orderEvents, orderLines, orders, products, stockLevels, type OrderChannel, type OrderStatus } from "../db/schema";
import { AppError } from "../errors";
import { newReference } from "../secret";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { commerceState, requireFeature } from "./config";
import { shopLocation } from "./inventory";
import { assertQty } from "./money";
import { checkout, type TenderInput } from "./sales";

/**
 * Orders (Phase 20 §40–§42). An order is an intention to buy, from any channel
 * (in store, online, QR, partner, delivery). It holds no money and moves no
 * stock: confirming RESERVES stock (reserved_milli, never on_hand);
 * fulfilment turns it into a sale through `checkout`, priced at the moment
 * the order was placed, settled by the financial services like any sale.
 * Delivery providers would reach orders through the Phase 19 partner layer,
 * never by a coupling inside this module (none is built).
 *
 *   draft → placed → confirmed → preparing → ready → fulfilled → returned
 *   draft | placed | confirmed | preparing | ready → cancelled
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  draft: ["placed", "cancelled"],
  placed: ["confirmed", "cancelled"],
  confirmed: ["preparing", "ready", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["fulfilled", "cancelled"],
  fulfilled: ["returned"],
  cancelled: [],
  returned: [],
};
const RESERVING: ReadonlySet<OrderStatus> = new Set(["confirmed", "preparing", "ready"]);

export async function createOrder(db: Db, ctx: MerchantContext, input: { operationId: string; channel: OrderChannel; accountId?: string; lines: { productId: string; qtyMilli: number }[]; note?: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "orders");
  await requirePermission(db, ctx, "order.manage");
  const [prev] = await db.select().from(orders).where(and(eq(orders.shopId, ctx.shop.id), eq(orders.clientOperationId, input.operationId))).limit(1);
  if (prev) return orderDetail(db, ctx.shop.id, prev.id);
  if (input.accountId) {
    const [a] = await db.select({ id: customerAccounts.id }).from(customerAccounts).where(and(eq(customerAccounts.id, input.accountId), eq(customerAccounts.shopId, ctx.shop.id))).limit(1);
    if (!a) throw new AppError("NOT_FOUND");
  }
  const ids = [...new Set(input.lines.map((l) => l.productId))];
  if (!ids.length || ids.length !== input.lines.length || ids.length > 100) throw new AppError("VALIDATION", { fields: { lines: "unique_products_1_100" } });
  const ps = await db.select().from(products).where(and(inArray(products.id, ids), eq(products.merchantId, ctx.shop.merchantId), eq(products.status, "active")));
  if (ps.length !== ids.length) throw new AppError("NOT_FOUND");
  for (const l of input.lines) assertQty(ps.find((p) => p.id === l.productId)!.unit, l.qtyMilli);
  const id = await db.transaction(async (tx) => {
    const now = new Date();
    const [o] = await tx.insert(orders).values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, accountId: input.accountId ?? null, channel: input.channel, status: "placed", number: newReference("O"), note: input.note?.slice(0, 200) ?? null, clientOperationId: input.operationId, placedAt: now, createdBy: ctx.userId }).returning();
    await tx.insert(orderLines).values(input.lines.map((l) => ({ orderId: o!.id, productId: l.productId, qtyMilli: l.qtyMilli })));
    await tx.insert(orderEvents).values({ orderId: o!.id, fromStatus: null, toStatus: "placed", actorUserId: ctx.userId });
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.order_changed", entityType: "order", entityId: o!.id, requestId: ctx.requestId, metadata: { to: "placed", channel: input.channel, lines: input.lines.length } });
    await emit(tx, { shopId: ctx.shop.id, type: "OrderCreated", aggregateType: "order", aggregateId: o!.id, payload: { orderId: o!.id, number: o!.number, channel: input.channel } });
    return o!.id;
  });
  return orderDetail(db, ctx.shop.id, id);
}

async function lockOrder(tx: Tx, ctx: MerchantContext, id: string) {
  const [o] = await tx.select().from(orders).where(and(eq(orders.id, id), eq(orders.shopId, ctx.shop.id))).limit(1).for("update");
  if (!o) throw new AppError("NOT_FOUND");
  return o;
}

/** Reserve (+) or release (−) the order's quantities at the shop location. Touches reserved_milli only. */
async function reserve(tx: Tx, ctx: MerchantContext, orderId: string, sign: 1 | -1) {
  const loc = await shopLocation(tx, ctx);
  const lines = await tx.select({ productId: orderLines.productId, qty: orderLines.qtyMilli, track: products.trackStock }).from(orderLines).innerJoin(products, eq(products.id, orderLines.productId)).where(eq(orderLines.orderId, orderId));
  for (const l of lines) {
    if (!l.track) continue;
    await tx
      .insert(stockLevels)
      .values({ locationId: loc.id, productId: l.productId, onHandMilli: 0, reservedMilli: Math.max(0, sign * l.qty) })
      .onConflictDoUpdate({ target: [stockLevels.locationId, stockLevels.productId], set: { reservedMilli: sql`greatest(0, ${stockLevels.reservedMilli} + ${sign * l.qty})`, updatedAt: new Date() } });
  }
}

async function moveOrder(tx: Tx, ctx: MerchantContext, o: typeof orders.$inferSelect, to: OrderStatus, set: Partial<typeof orders.$inferInsert> = {}, reason?: string) {
  if (!ORDER_TRANSITIONS[o.status].includes(to)) throw new AppError("INVALID_STATE", { from: o.status, to });
  const inventoryOn = (await commerceState(tx, ctx.shop.merchantId, ctx.shop.id)).some((s) => s.feature === "inventory" && s.usable);
  if (inventoryOn) {
    if (!RESERVING.has(o.status) && RESERVING.has(to)) await reserve(tx, ctx, o.id, 1);
    if (RESERVING.has(o.status) && !RESERVING.has(to)) await reserve(tx, ctx, o.id, -1);
  }
  const [u] = await tx.update(orders).set({ ...set, status: to, updatedAt: new Date() }).where(and(eq(orders.id, o.id), eq(orders.status, o.status))).returning();
  if (!u) throw new AppError("INVALID_STATE", { from: o.status, to });
  await tx.insert(orderEvents).values({ orderId: o.id, fromStatus: o.status, toStatus: to, actorUserId: ctx.userId, reason: reason ?? null });
  await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.order_changed", entityType: "order", entityId: o.id, requestId: ctx.requestId, metadata: { from: o.status, to, reason: reason ?? null } });
  await emit(tx, { shopId: ctx.shop.id, type: to === "fulfilled" ? "OrderCompleted" : "OrderStatusChanged", aggregateType: "order", aggregateId: o.id, payload: { orderId: o.id, from: o.status, to } });
  return u;
}

/** confirm / preparing / ready / cancel. Fulfilment has its own function (it creates the sale). */
export async function advanceOrder(db: Db, ctx: MerchantContext, id: string, to: "confirmed" | "preparing" | "ready" | "cancelled", reason?: string) {
  await requireFeature(db, ctx, "orders");
  await requirePermission(db, ctx, "order.manage");
  if (to === "cancelled" && (!reason || reason.trim().length < 3)) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  await db.transaction(async (tx) => moveOrder(tx, ctx, await lockOrder(tx, ctx, id), to, {}, reason?.trim()));
  return orderDetail(db, ctx.shop.id, id);
}

/**
 * Fulfil: a sale is created by `checkout` (channel "order", priced as at
 * placement, same financial services), the reservation is released and the
 * order points at the sale — all in the sale's transaction.
 */
export async function fulfilOrder(db: Db, ctx: MerchantContext, id: string, input: { operationId: string; tender: TenderInput }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "orders");
  await requirePermission(db, ctx, "order.manage");
  const [o] = await db.select().from(orders).where(and(eq(orders.id, id), eq(orders.shopId, ctx.shop.id))).limit(1);
  if (!o) throw new AppError("NOT_FOUND");
  if (o.status === "fulfilled" && o.saleId) return orderDetail(db, ctx.shop.id, id);
  if (o.status !== "ready") throw new AppError("INVALID_STATE", { from: o.status, to: "fulfilled" });
  const lines = await db.select().from(orderLines).where(eq(orderLines.orderId, id));
  await checkout(
    db,
    ctx,
    { operationId: input.operationId, accountId: o.accountId ?? undefined, lines: lines.map((l) => ({ productId: l.productId, qtyMilli: l.qtyMilli })), tender: input.tender },
    "merchant_app",
    {
      channel: "order",
      orderId: id,
      pricedAt: o.placedAt ?? o.createdAt,
      inTx: async (tx, saleId) => {
        const locked = await lockOrder(tx, ctx, id);
        await moveOrder(tx, ctx, locked, "fulfilled", { saleId });
      },
    },
  );
  return orderDetail(db, ctx.shop.id, id);
}

export async function orderDetail(db: Executor, shopId: string, id: string) {
  const [o] = await db.select().from(orders).where(and(eq(orders.id, id), eq(orders.shopId, shopId))).limit(1);
  if (!o) throw new AppError("NOT_FOUND");
  const [lines, events] = await Promise.all([
    db.select({ productId: orderLines.productId, name: products.name, unit: products.unit, qtyMilli: orderLines.qtyMilli }).from(orderLines).innerJoin(products, eq(products.id, orderLines.productId)).where(eq(orderLines.orderId, id)),
    db.select().from(orderEvents).where(eq(orderEvents.orderId, id)).orderBy(orderEvents.createdAt),
  ]);
  return { ...o, lines, events };
}

export async function listOrders(db: Executor, ctx: MerchantContext, q: { status?: OrderStatus }) {
  await requireFeature(db, ctx, "orders");
  await requirePermission(db, ctx, "order.manage");
  return db.select().from(orders).where(and(eq(orders.shopId, ctx.shop.id), q.status ? eq(orders.status, q.status) : undefined)).orderBy(desc(orders.createdAt)).limit(50);
}
