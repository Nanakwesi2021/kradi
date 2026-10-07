import "server-only";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { Db, Executor, Tx } from "../db/client";
import { inventoryMovements, products, stockCountLines, stockCounts, stockLevels, stockLocations, stockTransferLines, stockTransfers, type MovementSource, type MovementType } from "../db/schema";
import { AppError } from "../errors";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { can } from "../auth/permissions";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { commerceSetting, requireFeature } from "./config";
import { assertQty, mulDiv, MILLI } from "./money";

/**
 * Inventory (Phase 20 §10–§16, §85). The movement history is the source of
 * truth: current stock = Σ movements per (location, product). `stock_levels`
 * is a cache maintained by a database trigger on every movement insert, and a
 * second trigger refuses any other write to `on_hand` (migration 0019). So
 * stock can never be overwritten, only moved, and every move is attributable.
 *
 * Negative stock: a SALE (and an offline sale replayed later) may take stock
 * below zero: a sale that happened is never refused because the count was
 * wrong. Every other decrease (transfer out, damage, loss, negative
 * adjustment) is refused below zero (INSUFFICIENT_STOCK). Negative levels are
 * reported by reconciliation for a count, never silently fixed.
 */

const INCREASE: ReadonlySet<MovementType> = new Set(["PURCHASE", "RETURN", "TRANSFER_IN", "OPENING_BALANCE"]);

export interface MovementInput {
  merchantId: string;
  locationId: string;
  productId: string;
  type: MovementType;
  /** Signed: positive for increases, negative for decreases (ADJUSTMENT either). */
  qtyMilli: number;
  sourceType: MovementSource;
  sourceId?: string | null;
  operationId: string;
  actorUserId: string;
  reason?: string | null;
  unitCostMinor?: number | null;
  deviceId?: string | null;
  occurredAt?: Date;
  /** false only for SALE (see above). */
  guardNegative: boolean;
}

/**
 * The ONLY writer of inventory_movements. Idempotent per (location, operation
 * id): a retry returns the movement already recorded; the same id with other
 * content is refused (IDEMPOTENCY_MISMATCH). Must run inside a transaction.
 */
export async function applyMovement(tx: Tx, m: MovementInput) {
  if (!Number.isSafeInteger(m.qtyMilli) || m.qtyMilli === 0) throw new AppError("VALIDATION", { fields: { qtyMilli: "non_zero_integer" } });
  if (m.type !== "ADJUSTMENT" && INCREASE.has(m.type) !== m.qtyMilli > 0) throw new AppError("VALIDATION", { fields: { qtyMilli: "sign" } });
  const [prev] = await tx
    .select()
    .from(inventoryMovements)
    .where(and(eq(inventoryMovements.locationId, m.locationId), eq(inventoryMovements.operationId, m.operationId)))
    .limit(1);
  if (prev) {
    if (prev.productId !== m.productId || prev.qtyMilli !== m.qtyMilli || prev.type !== m.type) throw new AppError("IDEMPOTENCY_MISMATCH");
    return { movement: prev, replayed: true };
  }
  if (m.guardNegative && m.qtyMilli < 0) {
    // Lock the level row (serialises concurrent decreases of the same product here).
    const [lvl] = await tx
      .select({ onHand: stockLevels.onHandMilli })
      .from(stockLevels)
      .where(and(eq(stockLevels.locationId, m.locationId), eq(stockLevels.productId, m.productId)))
      .for("update");
    const onHand = lvl?.onHand ?? 0;
    if (onHand + m.qtyMilli < 0) throw new AppError("INSUFFICIENT_STOCK", { onHandMilli: onHand, requestedMilli: -m.qtyMilli });
  }
  const [row] = await tx
    .insert(inventoryMovements)
    .values({
      merchantId: m.merchantId,
      locationId: m.locationId,
      productId: m.productId,
      type: m.type,
      qtyMilli: m.qtyMilli,
      unitCostMinor: m.unitCostMinor ?? null,
      sourceType: m.sourceType,
      sourceId: m.sourceId ?? null,
      operationId: m.operationId,
      reason: m.reason ?? null,
      actorUserId: m.actorUserId,
      deviceId: m.deviceId ?? null,
      occurredAt: m.occurredAt ?? new Date(),
    })
    .returning();
  return { movement: row!, replayed: false };
}

// ---------------------------------------------------------------- locations

/** The shop's own stock location (created on first use). */
export async function shopLocation(db: Executor, ctx: MerchantContext) {
  const find = () => db.select().from(stockLocations).where(and(eq(stockLocations.shopId, ctx.shop.id), eq(stockLocations.kind, "shop"))).limit(1);
  const [l] = await find();
  if (l) return l;
  await db.insert(stockLocations).values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, kind: "shop", name: ctx.shop.name }).onConflictDoNothing();
  return (await find())[0]!;
}

/** Locations this shop's staff operate: the shop floor and warehouses attached to the shop. */
export async function myLocations(db: Executor, ctx: MerchantContext) {
  await shopLocation(db, ctx);
  return db.select().from(stockLocations).where(and(eq(stockLocations.shopId, ctx.shop.id), eq(stockLocations.status, "active"))).orderBy(asc(stockLocations.kind), asc(stockLocations.name));
}

/** A location this shop operates; anything else (other shop, other organization) is NOT_FOUND. */
export async function ownLocation(db: Executor, ctx: MerchantContext, locationId?: string | null) {
  if (!locationId) return shopLocation(db, ctx);
  const [l] = await db.select().from(stockLocations).where(and(eq(stockLocations.id, locationId), eq(stockLocations.shopId, ctx.shop.id))).limit(1);
  if (!l) throw new AppError("NOT_FOUND");
  return l;
}

/** Organization locations (any shop of the same merchant): valid transfer destinations. */
export async function organizationLocations(db: Executor, ctx: MerchantContext) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.transfer");
  return db
    .select({ id: stockLocations.id, name: stockLocations.name, kind: stockLocations.kind, shopId: stockLocations.shopId })
    .from(stockLocations)
    .where(and(eq(stockLocations.merchantId, ctx.shop.merchantId), eq(stockLocations.status, "active")))
    .orderBy(asc(stockLocations.name))
    .limit(200);
}

export async function createWarehouse(db: Db, ctx: MerchantContext, name: string) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "shop.settings");
  const [l] = await db.insert(stockLocations).values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, kind: "warehouse", name: name.trim().slice(0, 80) }).returning();
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.stock_adjusted", entityType: "stock_location", entityId: l!.id, requestId: ctx.requestId, metadata: { created: "warehouse", name: l!.name } });
  return l!;
}

async function merchantProduct(db: Executor, ctx: MerchantContext, productId: string) {
  const [p] = await db.select().from(products).where(and(eq(products.id, productId), eq(products.merchantId, ctx.shop.merchantId))).limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  return p;
}

// ---------------------------------------------------------------- manual movements

const MANUAL_TYPES = ["ADJUSTMENT", "DAMAGE", "LOSS", "OPENING_BALANCE"] as const;

/**
 * A manual stock change (manager): adjustment (±), damage, loss, or the opening
 * balance (once per product and location, before any other movement there).
 * A reason is mandatory; the movement is audited and emits InventoryAdjusted.
 */
export async function adjustStock(db: Db, ctx: MerchantContext, input: { locationId?: string; productId: string; type: (typeof MANUAL_TYPES)[number]; qtyMilli: number; reason: string; operationId: string; unitCostMinor?: number }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.adjust");
  if (!MANUAL_TYPES.includes(input.type)) throw new AppError("VALIDATION", { fields: { type: "manual_types_only" } });
  if (!input.reason || input.reason.trim().length < 3) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  const loc = await ownLocation(db, ctx, input.locationId);
  const p = await merchantProduct(db, ctx, input.productId);
  assertQty(p.unit, Math.abs(input.qtyMilli));
  const signed = input.type === "ADJUSTMENT" ? input.qtyMilli : input.type === "OPENING_BALANCE" ? Math.abs(input.qtyMilli) : -Math.abs(input.qtyMilli);
  return db.transaction(async (tx) => {
    if (input.type === "OPENING_BALANCE") {
      const [any] = await tx.select({ id: inventoryMovements.id, op: inventoryMovements.operationId }).from(inventoryMovements).where(and(eq(inventoryMovements.locationId, loc.id), eq(inventoryMovements.productId, p.id))).limit(1);
      if (any && any.op !== input.operationId) throw new AppError("INVALID_STATE", { reason: "opening_balance_after_movements" });
    }
    const r = await applyMovement(tx, { merchantId: ctx.shop.merchantId, locationId: loc.id, productId: p.id, type: input.type, qtyMilli: signed, sourceType: "manual", operationId: input.operationId, actorUserId: ctx.userId, reason: input.reason.trim(), unitCostMinor: input.unitCostMinor ?? p.costMinor, guardNegative: true });
    if (!r.replayed) {
      await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.stock_adjusted", entityType: "inventory_movement", entityId: r.movement.id, requestId: ctx.requestId, metadata: { productId: p.id, locationId: loc.id, type: input.type, qtyMilli: signed, reason: input.reason.trim() } });
      await emit(tx, { shopId: ctx.shop.id, type: "InventoryAdjusted", aggregateType: "stock", aggregateId: p.id, payload: { productId: p.id, locationId: loc.id, movementId: r.movement.id, type: input.type, qtyMilli: signed } });
    }
    return { movementId: r.movement.id, replayed: r.replayed, ...(await levelOf(tx, loc.id, p.id)) };
  });
}

async function levelOf(db: Executor, locationId: string, productId: string) {
  const [l] = await db.select().from(stockLevels).where(and(eq(stockLevels.locationId, locationId), eq(stockLevels.productId, productId))).limit(1);
  const onHand = l?.onHandMilli ?? 0;
  const reserved = l?.reservedMilli ?? 0;
  return { onHandMilli: onHand, reservedMilli: reserved, availableMilli: onHand - reserved };
}

// ---------------------------------------------------------------- stock views and alerts (§47)

export type StockFilter = "all" | "low" | "out" | "over" | "negative";

export async function stockList(db: Executor, ctx: MerchantContext, q: { locationId?: string; filter?: StockFilter; text?: string; limit?: number }) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.read");
  const loc = await ownLocation(db, ctx, q.locationId);
  const limit = Math.min(Math.max(q.limit ?? 100, 1), 200);
  const onHand = sql<number>`coalesce(${stockLevels.onHandMilli}, 0)`;
  const reserved = sql<number>`coalesce(${stockLevels.reservedMilli}, 0)`;
  const filter = q.filter ?? "all";
  const cond =
    filter === "low"
      ? sql`${products.lowStockMilli} is not null and ${onHand} - ${reserved} <= ${products.lowStockMilli} and ${onHand} - ${reserved} > 0`
      : filter === "out"
        ? sql`${onHand} - ${reserved} <= 0`
        : filter === "over"
          ? sql`${products.overstockMilli} is not null and ${onHand} > ${products.overstockMilli}`
          : filter === "negative"
            ? sql`${onHand} < 0`
            : sql`true`;
  const text = q.text?.trim().toLowerCase();
  const rows = await db
    .select({ productId: products.id, name: products.name, sku: products.sku, unit: products.unit, lowStockMilli: products.lowStockMilli, overstockMilli: products.overstockMilli, costMinor: products.costMinor, onHandMilli: onHand, reservedMilli: reserved })
    .from(products)
    .leftJoin(stockLevels, and(eq(stockLevels.productId, products.id), eq(stockLevels.locationId, loc.id)))
    .where(and(eq(products.merchantId, ctx.shop.merchantId), eq(products.status, "active"), eq(products.trackStock, true), cond, text ? sql`(${products.nameSearch} like ${text + "%"} or lower(${products.sku}) = ${text})` : undefined))
    .orderBy(asc(products.nameSearch))
    .limit(limit);
  return {
    location: { id: loc.id, name: loc.name, kind: loc.kind },
    items: rows.map((r) => {
      const onHandMilli = Number(r.onHandMilli);
      const reservedMilli = Number(r.reservedMilli);
      const available = onHandMilli - reservedMilli;
      const alert: "negative" | "out" | "low" | "over" | null = onHandMilli < 0 ? "negative" : available <= 0 ? "out" : r.lowStockMilli !== null && available <= r.lowStockMilli ? "low" : r.overstockMilli !== null && onHandMilli > r.overstockMilli ? "over" : null;
      return { ...r, onHandMilli, reservedMilli, availableMilli: available, alert };
    }),
  };
}

export async function movementHistory(db: Executor, ctx: MerchantContext, productId: string, q: { locationId?: string; limit?: number }) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.read");
  const loc = await ownLocation(db, ctx, q.locationId);
  await merchantProduct(db, ctx, productId);
  const items = await db
    .select({ id: inventoryMovements.id, type: inventoryMovements.type, qtyMilli: inventoryMovements.qtyMilli, sourceType: inventoryMovements.sourceType, sourceId: inventoryMovements.sourceId, reason: inventoryMovements.reason, actorUserId: inventoryMovements.actorUserId, occurredAt: inventoryMovements.occurredAt, createdAt: inventoryMovements.createdAt })
    .from(inventoryMovements)
    .where(and(eq(inventoryMovements.locationId, loc.id), eq(inventoryMovements.productId, productId)))
    .orderBy(desc(inventoryMovements.createdAt))
    .limit(Math.min(q.limit ?? 50, 200));
  return { ...(await levelOf(db, loc.id, productId)), items };
}

// ---------------------------------------------------------------- stock counts (§14)

export async function startCount(db: Db, ctx: MerchantContext, input: { locationId?: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.count");
  const loc = await ownLocation(db, ctx, input.locationId);
  const [c] = await db.insert(stockCounts).values({ merchantId: ctx.shop.merchantId, locationId: loc.id, createdBy: ctx.userId }).returning();
  return c!;
}

async function ownCount(db: Executor, ctx: MerchantContext, countId: string) {
  const [c] = await db
    .select({ count: stockCounts, shopId: stockLocations.shopId })
    .from(stockCounts)
    .innerJoin(stockLocations, eq(stockLocations.id, stockCounts.locationId))
    .where(and(eq(stockCounts.id, countId), eq(stockLocations.shopId, ctx.shop.id)))
    .limit(1);
  if (!c) throw new AppError("NOT_FOUND");
  return c.count;
}

export async function recordCountLine(db: Db, ctx: MerchantContext, countId: string, input: { productId: string; countedMilli: number; reason?: string }) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.count");
  const c = await ownCount(db, ctx, countId);
  if (c.status !== "open") throw new AppError("INVALID_STATE", { status: c.status });
  const p = await merchantProduct(db, ctx, input.productId);
  if (!Number.isSafeInteger(input.countedMilli) || input.countedMilli < 0) throw new AppError("VALIDATION", { fields: { countedMilli: "non_negative_integer" } });
  if (input.countedMilli > 0) assertQty(p.unit, input.countedMilli, "countedMilli");
  await db
    .insert(stockCountLines)
    .values({ countId, productId: p.id, countedMilli: input.countedMilli, reason: input.reason ?? null })
    .onConflictDoUpdate({ target: [stockCountLines.countId, stockCountLines.productId], set: { countedMilli: input.countedMilli, reason: input.reason ?? null, updatedAt: new Date() } });
  return { countId, productId: p.id, countedMilli: input.countedMilli };
}

/**
 * Submit: the expected quantity is snapshotted now (the count describes this
 * moment), differences are computed and valued at cost. Review is required
 * when a line's value difference reaches the threshold, or when the counter
 * cannot adjust stock. Otherwise the counter's own adjustment is applied.
 */
export async function submitCount(db: Db, ctx: MerchantContext, countId: string) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.count");
  const threshold = (await commerceSetting(db, ctx.shop.merchantId, ctx.shop.id, "count_approval_value_minor")).value;
  return db.transaction(async (tx) => {
    const c = await ownCount(tx, ctx, countId);
    if (c.status !== "open") throw new AppError("INVALID_STATE", { status: c.status });
    const lines = await tx
      .select({ productId: stockCountLines.productId, counted: stockCountLines.countedMilli, cost: products.costMinor, onHand: sql<number>`coalesce(${stockLevels.onHandMilli}, 0)` })
      .from(stockCountLines)
      .innerJoin(products, eq(products.id, stockCountLines.productId))
      .leftJoin(stockLevels, and(eq(stockLevels.productId, stockCountLines.productId), eq(stockLevels.locationId, c.locationId)))
      .where(eq(stockCountLines.countId, countId));
    if (!lines.length) throw new AppError("VALIDATION", { fields: { lines: "empty" } });
    let maxValue = 0;
    for (const l of lines) {
      const expected = Number(l.onHand);
      const diff = l.counted - expected;
      maxValue = Math.max(maxValue, l.cost ? mulDiv(l.cost, Math.abs(diff), MILLI) : 0);
      await tx.update(stockCountLines).set({ expectedMilli: expected, differenceMilli: diff }).where(and(eq(stockCountLines.countId, countId), eq(stockCountLines.productId, l.productId)));
    }
    const approvalRequired = maxValue >= threshold || !can(ctx.role, "inventory.adjust");
    await tx.update(stockCounts).set({ status: "submitted", approvalRequired, submittedBy: ctx.userId, submittedAt: new Date() }).where(eq(stockCounts.id, countId));
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.count_submitted", entityType: "stock_count", entityId: countId, requestId: ctx.requestId, metadata: { lines: lines.length, maxValueDifferenceMinor: maxValue, thresholdMinor: threshold, approvalRequired } });
    if (!approvalRequired) return applyCount(tx, ctx, countId, "approved", "auto: below review threshold");
    return { countId, status: "submitted" as const, approvalRequired };
  });
}

/** A reviewer (inventory.adjust, not the submitter when review was required) approves or rejects. */
export async function reviewCount(db: Db, ctx: MerchantContext, countId: string, input: { decision: "approved" | "rejected"; reason: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.adjust");
  if (!input.reason || input.reason.trim().length < 3) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  return db.transaction(async (tx) => {
    const c = await ownCount(tx, ctx, countId);
    if (c.status !== "submitted") throw new AppError("INVALID_STATE", { status: c.status });
    if (c.approvalRequired && c.submittedBy === ctx.userId) throw new AppError("FORBIDDEN", { reason: "four_eyes" });
    return applyCount(tx, ctx, countId, input.decision, input.reason.trim());
  });
}

async function applyCount(tx: Tx, ctx: MerchantContext, countId: string, decision: "approved" | "rejected", reason: string) {
  const [c] = await tx.update(stockCounts).set({ status: decision, reviewedBy: ctx.userId, reviewedAt: new Date(), reviewReason: reason }).where(eq(stockCounts.id, countId)).returning();
  let adjusted = 0;
  if (decision === "approved") {
    const lines = await tx.select().from(stockCountLines).where(eq(stockCountLines.countId, countId));
    for (const l of lines) {
      if (!l.differenceMilli) continue;
      await applyMovement(tx, { merchantId: c!.merchantId, locationId: c!.locationId, productId: l.productId, type: "ADJUSTMENT", qtyMilli: l.differenceMilli, sourceType: "stock_count", sourceId: countId, operationId: `count:${countId}:${l.productId}`, actorUserId: ctx.userId, reason: `count: ${l.reason ?? reason}`, guardNegative: false });
      adjusted += 1;
    }
    if (adjusted) await emit(tx, { shopId: ctx.shop.id, type: "InventoryAdjusted", aggregateType: "stock", aggregateId: countId, payload: { countId, locationId: c!.locationId, lines: adjusted, source: "stock_count" } });
  }
  await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.count_reviewed", entityType: "stock_count", entityId: countId, requestId: ctx.requestId, metadata: { decision, reason, adjustedLines: adjusted } });
  return { countId, status: decision, approvalRequired: c!.approvalRequired, adjustedLines: adjusted };
}

export async function countDetail(db: Executor, ctx: MerchantContext, countId: string) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.read");
  const c = await ownCount(db, ctx, countId);
  const lines = await db
    .select({ productId: stockCountLines.productId, name: products.name, unit: products.unit, countedMilli: stockCountLines.countedMilli, expectedMilli: stockCountLines.expectedMilli, differenceMilli: stockCountLines.differenceMilli, reason: stockCountLines.reason })
    .from(stockCountLines)
    .innerJoin(products, eq(products.id, stockCountLines.productId))
    .where(eq(stockCountLines.countId, countId))
    .orderBy(asc(products.nameSearch));
  return { ...c, lines };
}

// ---------------------------------------------------------------- transfers between locations (§15)

export async function createTransfer(db: Db, ctx: MerchantContext, input: { fromLocationId?: string; toLocationId: string; lines: { productId: string; qtyMilli: number }[]; note?: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.transfer");
  const from = await ownLocation(db, ctx, input.fromLocationId);
  const [to] = await db.select().from(stockLocations).where(and(eq(stockLocations.id, input.toLocationId), eq(stockLocations.merchantId, ctx.shop.merchantId), eq(stockLocations.status, "active"))).limit(1);
  if (!to) throw new AppError("NOT_FOUND");
  if (to.id === from.id) throw new AppError("VALIDATION", { fields: { toLocationId: "same_location" } });
  const ids = [...new Set(input.lines.map((l) => l.productId))];
  if (ids.length !== input.lines.length || !ids.length || ids.length > 200) throw new AppError("VALIDATION", { fields: { lines: "unique_products_1_200" } });
  const ps = await db.select().from(products).where(and(inArray(products.id, ids), eq(products.merchantId, ctx.shop.merchantId)));
  if (ps.length !== ids.length) throw new AppError("NOT_FOUND");
  for (const l of input.lines) assertQty(ps.find((p) => p.id === l.productId)!.unit, l.qtyMilli);
  return db.transaction(async (tx) => {
    const [t] = await tx.insert(stockTransfers).values({ merchantId: ctx.shop.merchantId, fromLocationId: from.id, toLocationId: to.id, note: input.note ?? null, createdBy: ctx.userId }).returning();
    await tx.insert(stockTransferLines).values(input.lines.map((l) => ({ transferId: t!.id, productId: l.productId, qtySentMilli: l.qtyMilli })));
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.transfer_changed", entityType: "stock_transfer", entityId: t!.id, requestId: ctx.requestId, metadata: { to: "draft", from: from.id, toLocation: to.id, lines: input.lines.length } });
    return t!;
  });
}

async function transferFor(db: Executor, ctx: MerchantContext, id: string, side: "from" | "to") {
  const loc = side === "from" ? stockTransfers.fromLocationId : stockTransfers.toLocationId;
  const [r] = await db
    .select({ t: stockTransfers })
    .from(stockTransfers)
    .innerJoin(stockLocations, eq(stockLocations.id, loc))
    .where(and(eq(stockTransfers.id, id), eq(stockLocations.shopId, ctx.shop.id)))
    .for("update", { of: stockTransfers })
    .limit(1);
  if (!r) throw new AppError("NOT_FOUND");
  return r.t;
}

/** Send: TRANSFER_OUT at the source for every line (refused below zero), status sent. */
export async function sendTransfer(db: Db, ctx: MerchantContext, id: string) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.transfer");
  return db.transaction(async (tx) => {
    const t = await transferFor(tx, ctx, id, "from");
    if (t.status !== "draft") throw new AppError("INVALID_STATE", { status: t.status });
    const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id));
    for (const l of lines) await applyMovement(tx, { merchantId: t.merchantId, locationId: t.fromLocationId, productId: l.productId, type: "TRANSFER_OUT", qtyMilli: -l.qtySentMilli, sourceType: "transfer", sourceId: id, operationId: `transfer:${id}:out:${l.productId}`, actorUserId: ctx.userId, guardNegative: true });
    await tx.update(stockTransfers).set({ status: "sent", sentBy: ctx.userId, sentAt: new Date() }).where(eq(stockTransfers.id, id));
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.transfer_changed", entityType: "stock_transfer", entityId: id, requestId: ctx.requestId, metadata: { from: "draft", to: "sent" } });
    await emit(tx, { shopId: ctx.shop.id, type: "StockTransferred", aggregateType: "stock_transfer", aggregateId: id, payload: { transferId: id, status: "sent", lines: lines.length } });
    return { id, status: "sent" as const };
  });
}

/**
 * Receive at the destination (its own staff). Received quantities may differ
 * from what was sent: the difference is NOT corrected; the transfer is flagged
 * `discrepancy` and reported by reconciliation for a decision (§13).
 */
export async function receiveTransfer(db: Db, ctx: MerchantContext, id: string, input: { lines: { productId: string; qtyMilli: number }[] }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "purchase.receive");
  return db.transaction(async (tx) => {
    const t = await transferFor(tx, ctx, id, "to");
    if (t.status !== "sent") throw new AppError("INVALID_STATE", { status: t.status });
    const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, id));
    const got = new Map(input.lines.map((l) => [l.productId, l.qtyMilli]));
    for (const k of got.keys()) if (!lines.some((l) => l.productId === k)) throw new AppError("VALIDATION", { fields: { lines: "unknown_product" } });
    let discrepancy = false;
    for (const l of lines) {
      const q = got.get(l.productId) ?? 0;
      if (!Number.isSafeInteger(q) || q < 0) throw new AppError("VALIDATION", { fields: { qtyMilli: "non_negative_integer" } });
      if (q !== l.qtySentMilli) discrepancy = true;
      await tx.update(stockTransferLines).set({ qtyReceivedMilli: q }).where(and(eq(stockTransferLines.transferId, id), eq(stockTransferLines.productId, l.productId)));
      if (q > 0) await applyMovement(tx, { merchantId: t.merchantId, locationId: t.toLocationId, productId: l.productId, type: "TRANSFER_IN", qtyMilli: q, sourceType: "transfer", sourceId: id, operationId: `transfer:${id}:in:${l.productId}`, actorUserId: ctx.userId, guardNegative: false });
    }
    await tx.update(stockTransfers).set({ status: "received", receivedBy: ctx.userId, receivedAt: new Date(), discrepancy }).where(eq(stockTransfers.id, id));
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.transfer_changed", entityType: "stock_transfer", entityId: id, requestId: ctx.requestId, metadata: { from: "sent", to: "received", discrepancy } });
    await emit(tx, { shopId: ctx.shop.id, type: "StockTransferred", aggregateType: "stock_transfer", aggregateId: id, payload: { transferId: id, status: "received", discrepancy } });
    return { id, status: "received" as const, discrepancy };
  });
}

/** Only a draft can be cancelled; once sent, goods are in transit and must be received (possibly as zero). */
export async function cancelTransfer(db: Db, ctx: MerchantContext, id: string) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.transfer");
  return db.transaction(async (tx) => {
    const t = await transferFor(tx, ctx, id, "from");
    if (t.status !== "draft") throw new AppError("INVALID_STATE", { status: t.status });
    await tx.update(stockTransfers).set({ status: "cancelled", cancelledBy: ctx.userId }).where(eq(stockTransfers.id, id));
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.transfer_changed", entityType: "stock_transfer", entityId: id, requestId: ctx.requestId, metadata: { from: "draft", to: "cancelled" } });
    return { id, status: "cancelled" as const };
  });
}

export async function listTransfers(db: Executor, ctx: MerchantContext) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.read");
  const mine = db.select({ id: stockLocations.id }).from(stockLocations).where(eq(stockLocations.shopId, ctx.shop.id));
  return db
    .select()
    .from(stockTransfers)
    .where(or(inArray(stockTransfers.fromLocationId, mine), inArray(stockTransfers.toLocationId, mine)))
    .orderBy(desc(stockTransfers.createdAt))
    .limit(50);
}

// ---------------------------------------------------------------- reconciliation (§13): detect, never correct

export type InventoryFinding =
  | { kind: "level_mismatch"; locationId: string; productId: string; cachedMilli: number; movementsMilli: number }
  | { kind: "negative_stock"; locationId: string; productId: string; onHandMilli: number }
  | { kind: "missing_reference"; movementId: string; sourceType: string; sourceId: string | null }
  | { kind: "duplicate_movement"; sourceType: string; sourceId: string; productId: string; type: string; count: number }
  | { kind: "transfer_mismatch"; transferId: string; productId: string; sentMilli: number; receivedMilli: number | null; outMilli: number; inMilli: number }
  | { kind: "count_mismatch"; countId: string; productId: string; differenceMilli: number; adjustedMilli: number };

const rowsOf = <T,>(r: unknown) => (r as { rows: T[] }).rows;

/**
 * Runs every inventory check for the locations of one organization (or one
 * shop). Read-only. Fixing is a human decision recorded as an ADJUSTMENT with
 * a reason (`adjustStock`).
 */
export async function inventoryReconciliation(db: Executor, scope: { merchantId: string; shopId?: string }): Promise<InventoryFinding[]> {
  const locFilter = scope.shopId ? sql`and l.shop_id = ${scope.shopId}` : sql``;
  const findings: InventoryFinding[] = [];
  const mismatch = rowsOf<{ location_id: string; product_id: string; cached: string; moved: string }>(
    await db.execute(sql`
      select sl.location_id, sl.product_id, sl.on_hand_milli as cached, coalesce(m.s, 0) as moved
      from stock_levels sl join stock_locations l on l.id = sl.location_id
      left join (select location_id, product_id, sum(qty_milli) s from inventory_movements where merchant_id = ${scope.merchantId} group by 1, 2) m
        on m.location_id = sl.location_id and m.product_id = sl.product_id
      where l.merchant_id = ${scope.merchantId} ${locFilter} and sl.on_hand_milli <> coalesce(m.s, 0)
      limit 500`),
  );
  for (const r of mismatch) findings.push({ kind: "level_mismatch", locationId: r.location_id, productId: r.product_id, cachedMilli: Number(r.cached), movementsMilli: Number(r.moved) });
  const neg = rowsOf<{ location_id: string; product_id: string; on_hand: string }>(
    await db.execute(sql`select sl.location_id, sl.product_id, sl.on_hand_milli on_hand from stock_levels sl join stock_locations l on l.id = sl.location_id where l.merchant_id = ${scope.merchantId} ${locFilter} and sl.on_hand_milli < 0 limit 500`),
  );
  for (const r of neg) findings.push({ kind: "negative_stock", locationId: r.location_id, productId: r.product_id, onHandMilli: Number(r.on_hand) });
  const missing = rowsOf<{ id: string; source_type: string; source_id: string | null }>(
    await db.execute(sql`
      select m.id, m.source_type, m.source_id from inventory_movements m join stock_locations l on l.id = m.location_id
      where m.merchant_id = ${scope.merchantId} ${locFilter} and (
        (m.source_type = 'sale' and not exists (select 1 from sales s where s.id = m.source_id))
        or (m.source_type = 'sale_return' and not exists (select 1 from sale_returns r where r.id = m.source_id))
        or (m.source_type = 'purchase_receipt' and not exists (select 1 from purchase_receipts r where r.id = m.source_id))
        or (m.source_type = 'transfer' and not exists (select 1 from stock_transfers t where t.id = m.source_id))
        or (m.source_type = 'stock_count' and not exists (select 1 from stock_counts c where c.id = m.source_id))
        or (m.source_type = 'order' and not exists (select 1 from orders o where o.id = m.source_id)))
      limit 500`),
  );
  for (const r of missing) findings.push({ kind: "missing_reference", movementId: r.id, sourceType: r.source_type, sourceId: r.source_id });
  const dup = rowsOf<{ source_type: string; source_id: string; product_id: string; type: string; n: number }>(
    await db.execute(sql`
      select m.source_type, m.source_id, m.product_id, m.type, count(*)::int n from inventory_movements m join stock_locations l on l.id = m.location_id
      where m.merchant_id = ${scope.merchantId} ${locFilter} and m.source_type in ('sale','purchase_receipt','transfer','stock_count') and m.source_id is not null
      group by 1, 2, 3, 4 having count(*) > 1 limit 500`),
  );
  for (const r of dup) findings.push({ kind: "duplicate_movement", sourceType: r.source_type, sourceId: r.source_id, productId: r.product_id, type: r.type, count: r.n });
  const tm = rowsOf<{ transfer_id: string; product_id: string; sent: string; received: string | null; out_q: string; in_q: string }>(
    await db.execute(sql`
      select t.id transfer_id, tl.product_id, tl.qty_sent_milli sent, tl.qty_received_milli received,
        coalesce((select -sum(qty_milli) from inventory_movements m where m.source_type = 'transfer' and m.source_id = t.id and m.product_id = tl.product_id and m.type = 'TRANSFER_OUT'), 0) out_q,
        coalesce((select sum(qty_milli) from inventory_movements m where m.source_type = 'transfer' and m.source_id = t.id and m.product_id = tl.product_id and m.type = 'TRANSFER_IN'), 0) in_q
      from stock_transfers t join stock_transfer_lines tl on tl.transfer_id = t.id join stock_locations l on l.id = t.from_location_id
      where t.merchant_id = ${scope.merchantId} and t.status in ('sent','received')
        ${scope.shopId ? sql`and (l.shop_id = ${scope.shopId} or exists (select 1 from stock_locations d where d.id = t.to_location_id and d.shop_id = ${scope.shopId}))` : sql``}
      limit 2000`),
  );
  for (const r of tm) {
    const sent = Number(r.sent), out = Number(r.out_q), inq = Number(r.in_q), rec = r.received === null ? null : Number(r.received);
    if (out !== sent || (rec !== null && (inq !== rec || rec !== sent))) findings.push({ kind: "transfer_mismatch", transferId: r.transfer_id, productId: r.product_id, sentMilli: sent, receivedMilli: rec, outMilli: out, inMilli: inq });
  }
  const cm = rowsOf<{ count_id: string; product_id: string; diff: string; adj: string }>(
    await db.execute(sql`
      select c.id count_id, cl.product_id, cl.difference_milli diff,
        coalesce((select sum(qty_milli) from inventory_movements m where m.source_type = 'stock_count' and m.source_id = c.id and m.product_id = cl.product_id), 0) adj
      from stock_counts c join stock_count_lines cl on cl.count_id = c.id join stock_locations l on l.id = c.location_id
      where c.merchant_id = ${scope.merchantId} ${locFilter} and c.status = 'approved'
        and coalesce(cl.difference_milli, 0) <> coalesce((select sum(qty_milli) from inventory_movements m where m.source_type = 'stock_count' and m.source_id = c.id and m.product_id = cl.product_id), 0)
      limit 500`),
  );
  for (const r of cm) findings.push({ kind: "count_mismatch", countId: r.count_id, productId: r.product_id, differenceMilli: Number(r.diff), adjustedMilli: Number(r.adj) });
  return findings;
}

export async function myInventoryReconciliation(db: Executor, ctx: MerchantContext) {
  await requireFeature(db, ctx, "inventory");
  await requirePermission(db, ctx, "inventory.adjust");
  const findings = await inventoryReconciliation(db, { merchantId: ctx.shop.merchantId, shopId: ctx.shop.id });
  return { checkedAt: new Date().toISOString(), findings };
}
