import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { foldName } from "@/lib/search";
import type { Db, Executor, Tx } from "../db/client";
import { products, purchaseOrderEvents, purchaseOrderLines, purchaseOrders, purchaseReceipts, supplierProducts, suppliers, type PurchaseOrderStatus } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { newReference } from "../secret";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { can } from "../auth/permissions";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { commerceSetting, requireFeature } from "./config";
import { applyMovement, ownLocation } from "./inventory";
import { assertQty, lineGross } from "./money";

/**
 * Suppliers and procurement (Phase 20 §31–§34). Supplier money is recorded
 * as a status on the purchase order (unpaid / partial / paid): it is NOT the
 * customer credit ledger and nothing here posts to it. KREDI does not pay
 * suppliers.
 *
 *   draft → submitted → approved → ordered → partially_received → received
 *   draft | submitted | approved | ordered → cancelled
 *
 * Approval: an order whose total reaches the organization's threshold needs a
 * second person with purchase.approve (four eyes, also a DB CHECK). Below the
 * threshold, a submitter who may approve is approved at submission — a small
 * shop is never forced through an approval workflow.
 *
 * Receiving never overwrites stock: each received quantity is a PURCHASE
 * movement; differences from the order are recorded as discrepancies.
 */

export const PO_TRANSITIONS: Record<PurchaseOrderStatus, readonly PurchaseOrderStatus[]> = {
  draft: ["submitted", "cancelled"],
  submitted: ["approved", "cancelled"],
  approved: ["ordered", "cancelled"],
  ordered: ["partially_received", "received", "cancelled"],
  partially_received: ["partially_received", "received"],
  received: [],
  cancelled: [],
};

// ---------------------------------------------------------------- suppliers

export interface SupplierInput {
  name: string;
  reference?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  leadTimeDays?: number | null;
}

export async function createSupplier(db: Db, ctx: MerchantContext, input: SupplierInput) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.create");
  try {
    return await db.transaction(async (tx) => {
      const [s] = await tx
        .insert(suppliers)
        .values({ merchantId: ctx.shop.merchantId, name: input.name.trim(), nameSearch: foldName(input.name), reference: input.reference ?? null, contactName: input.contactName ?? null, phone: input.phone ?? null, email: input.email ?? null, leadTimeDays: input.leadTimeDays ?? null, createdBy: ctx.userId })
        .returning();
      await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.supplier_changed", entityType: "supplier", entityId: s!.id, requestId: ctx.requestId, metadata: { created: true, name: s!.name } });
      await emit(tx, { shopId: ctx.shop.id, type: "SupplierCreated", aggregateType: "supplier", aggregateId: s!.id, payload: { supplierId: s!.id } });
      return s!;
    });
  } catch (e) {
    if (isUniqueViolation(e, "suppliers_name_uq")) throw new AppError("CONFLICT", { fields: { name: "taken" } });
    throw e;
  }
}

async function ownSupplier(db: Executor, ctx: MerchantContext, id: string) {
  const [s] = await db.select().from(suppliers).where(and(eq(suppliers.id, id), eq(suppliers.merchantId, ctx.shop.merchantId))).limit(1);
  if (!s) throw new AppError("NOT_FOUND");
  return s;
}

export async function updateSupplier(db: Db, ctx: MerchantContext, id: string, patch: Partial<SupplierInput> & { status?: "active" | "archived" }) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.create");
  const before = await ownSupplier(db, ctx, id);
  const set: Partial<typeof suppliers.$inferInsert> = { updatedAt: new Date() };
  for (const k of ["name", "reference", "contactName", "phone", "email", "leadTimeDays", "status"] as const) if (patch[k] !== undefined) (set as Record<string, unknown>)[k] = patch[k];
  if (set.name) set.nameSearch = foldName(set.name);
  const [s] = await db.update(suppliers).set(set).where(and(eq(suppliers.id, id), eq(suppliers.merchantId, ctx.shop.merchantId))).returning();
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.supplier_changed", entityType: "supplier", entityId: id, requestId: ctx.requestId, metadata: { fields: Object.keys(patch), previousName: before.name } });
  return s!;
}

export async function searchSuppliers(db: Executor, ctx: MerchantContext, q: { text?: string; limit?: number }) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.receive");
  const text = q.text?.trim();
  return db
    .select({ id: suppliers.id, name: suppliers.name, reference: suppliers.reference, contactName: suppliers.contactName, phone: suppliers.phone, leadTimeDays: suppliers.leadTimeDays, status: suppliers.status })
    .from(suppliers)
    .where(and(eq(suppliers.merchantId, ctx.shop.merchantId), text ? sql`(${suppliers.nameSearch} like ${foldName(text) + "%"} or ${suppliers.reference} = ${text})` : undefined))
    .orderBy(asc(suppliers.nameSearch))
    .limit(Math.min(q.limit ?? 50, 100));
}

/** What a supplier sells us: supplier SKU and last agreed cost. */
export async function setSupplierProduct(db: Db, ctx: MerchantContext, supplierId: string, input: { productId: string; supplierSku?: string | null; costMinor?: number | null }) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.create");
  await ownSupplier(db, ctx, supplierId);
  const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, input.productId), eq(products.merchantId, ctx.shop.merchantId))).limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  if (input.costMinor !== undefined && input.costMinor !== null && (!Number.isSafeInteger(input.costMinor) || input.costMinor < 0)) throw new AppError("VALIDATION", { fields: { costMinor: "non_negative_integer" } });
  try {
    await db
      .insert(supplierProducts)
      .values({ supplierId, productId: p.id, merchantId: ctx.shop.merchantId, supplierSku: input.supplierSku ?? null, costMinor: input.costMinor ?? null })
      .onConflictDoUpdate({ target: [supplierProducts.supplierId, supplierProducts.productId], set: { supplierSku: input.supplierSku ?? null, costMinor: input.costMinor ?? null, updatedAt: new Date() } });
  } catch (e) {
    if (isUniqueViolation(e, "supplier_products_sku_uq")) throw new AppError("CONFLICT", { fields: { supplierSku: "taken" } });
    throw e;
  }
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.supplier_changed", entityType: "supplier", entityId: supplierId, requestId: ctx.requestId, metadata: { productId: p.id, supplierSku: input.supplierSku ?? null, costMinor: input.costMinor ?? null } });
  return { supplierId, productId: p.id, supplierSku: input.supplierSku ?? null, costMinor: input.costMinor ?? null };
}

// ---------------------------------------------------------------- purchase orders

export async function createPurchaseOrder(db: Db, ctx: MerchantContext, input: { supplierId: string; locationId?: string; lines: { productId: string; qtyMilli: number; unitCostMinor: number }[]; expectedAt?: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.create");
  await ownSupplier(db, ctx, input.supplierId);
  const loc = await ownLocation(db, ctx, input.locationId);
  const ids = [...new Set(input.lines.map((l) => l.productId))];
  if (!ids.length || ids.length !== input.lines.length || ids.length > 200) throw new AppError("VALIDATION", { fields: { lines: "unique_products_1_200" } });
  const ps = await db.select().from(products).where(and(inArray(products.id, ids), eq(products.merchantId, ctx.shop.merchantId)));
  if (ps.length !== ids.length) throw new AppError("NOT_FOUND");
  let total = 0;
  for (const l of input.lines) {
    assertQty(ps.find((p) => p.id === l.productId)!.unit, l.qtyMilli);
    if (!Number.isSafeInteger(l.unitCostMinor) || l.unitCostMinor < 0 || l.unitCostMinor > 100_000_000) throw new AppError("VALIDATION", { fields: { unitCostMinor: "non_negative_integer" } });
    total += lineGross(l.unitCostMinor, l.qtyMilli);
  }
  return db.transaction(async (tx) => {
    const [po] = await tx
      .insert(purchaseOrders)
      .values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, locationId: loc.id, supplierId: input.supplierId, number: newReference("PO"), totalMinor: total, expectedAt: input.expectedAt ? new Date(input.expectedAt) : null, createdBy: ctx.userId })
      .returning();
    await tx.insert(purchaseOrderLines).values(input.lines.map((l) => ({ poId: po!.id, productId: l.productId, qtyOrderedMilli: l.qtyMilli, unitCostMinor: l.unitCostMinor })));
    await tx.insert(purchaseOrderEvents).values({ poId: po!.id, fromStatus: null, toStatus: "draft", actorUserId: ctx.userId });
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.po_changed", entityType: "purchase_order", entityId: po!.id, requestId: ctx.requestId, metadata: { to: "draft", totalMinor: total, supplierId: input.supplierId, lines: input.lines.length } });
    await emit(tx, { shopId: ctx.shop.id, type: "PurchaseOrderCreated", aggregateType: "purchase_order", aggregateId: po!.id, payload: { poId: po!.id, number: po!.number, totalMinor: total, supplierId: input.supplierId } });
    return po!;
  });
}

async function lockPo(tx: Tx, ctx: MerchantContext, id: string) {
  const [po] = await tx.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.shopId, ctx.shop.id))).limit(1).for("update");
  if (!po) throw new AppError("NOT_FOUND");
  return po;
}

async function movePo(tx: Tx, ctx: MerchantContext, po: typeof purchaseOrders.$inferSelect, to: PurchaseOrderStatus, set: Partial<typeof purchaseOrders.$inferInsert> = {}, reason?: string) {
  if (!PO_TRANSITIONS[po.status].includes(to)) throw new AppError("INVALID_STATE", { from: po.status, to });
  const [u] = await tx.update(purchaseOrders).set({ ...set, status: to, updatedAt: new Date() }).where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.status, po.status))).returning();
  if (!u) throw new AppError("INVALID_STATE", { from: po.status, to });
  await tx.insert(purchaseOrderEvents).values({ poId: po.id, fromStatus: po.status, toStatus: to, actorUserId: ctx.userId, reason: reason ?? null });
  await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.po_changed", entityType: "purchase_order", entityId: po.id, requestId: ctx.requestId, metadata: { from: po.status, to, reason: reason ?? null, totalMinor: po.totalMinor } });
  await emit(tx, { shopId: ctx.shop.id, type: "PurchaseOrderStatusChanged", aggregateType: "purchase_order", aggregateId: po.id, payload: { poId: po.id, from: po.status, to } });
  return u;
}

export async function submitPurchaseOrder(db: Db, ctx: MerchantContext, id: string) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.create");
  const threshold = (await commerceSetting(db, ctx.shop.merchantId, ctx.shop.id, "po_approval_threshold_minor")).value;
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, ctx, id);
    const approvalRequired = po.totalMinor >= threshold;
    const submitted = await movePo(tx, ctx, po, "submitted", { submittedBy: ctx.userId, approvalRequired });
    // Below the threshold an approver's own submission is the approval (no forced workflow).
    if (!approvalRequired && can(ctx.role, "purchase.approve")) return movePo(tx, ctx, submitted, "approved", { approvedBy: ctx.userId }, "below approval threshold");
    return submitted;
  });
}

export async function approvePurchaseOrder(db: Db, ctx: MerchantContext, id: string, reason?: string) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.approve");
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, ctx, id);
    if (po.approvalRequired && (po.createdBy === ctx.userId || po.submittedBy === ctx.userId)) throw new AppError("FORBIDDEN", { reason: "four_eyes" });
    return movePo(tx, ctx, po, "approved", { approvedBy: ctx.userId }, reason);
  });
}

export async function markOrdered(db: Db, ctx: MerchantContext, id: string) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.create");
  return db.transaction(async (tx) => movePo(tx, ctx, await lockPo(tx, ctx, id), "ordered"));
}

export async function cancelPurchaseOrder(db: Db, ctx: MerchantContext, id: string, reason: string) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.create");
  if (!reason || reason.trim().length < 3) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  return db.transaction(async (tx) => movePo(tx, ctx, await lockPo(tx, ctx, id), "cancelled", {}, reason.trim()));
}

/**
 * Receive a delivery (any staff with purchase.receive). Idempotent per
 * operation id. Quantities above what was ordered are accepted (the goods are
 * in the shop) and recorded as an `over` discrepancy; short deliveries leave
 * the order partially received.
 */
export async function receivePurchaseOrder(db: Db, ctx: MerchantContext, id: string, input: { operationId: string; lines: { productId: string; qtyMilli: number }[] }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.receive");
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, ctx, id);
    const [prev] = await tx.select().from(purchaseReceipts).where(and(eq(purchaseReceipts.poId, id), eq(purchaseReceipts.operationId, input.operationId))).limit(1);
    if (prev) return { ...po, receiptId: prev.id, discrepancies: prev.discrepancies, replayed: true };
    if (po.status !== "ordered" && po.status !== "partially_received") throw new AppError("INVALID_STATE", { status: po.status });
    const lines = await tx.select({ l: purchaseOrderLines, unit: products.unit }).from(purchaseOrderLines).innerJoin(products, eq(products.id, purchaseOrderLines.productId)).where(eq(purchaseOrderLines.poId, id));
    const discrepancies: { productId: string; kind: string; orderedMilli: number; receivedMilli: number }[] = [];
    const received: { productId: string; qtyMilli: number }[] = [];
    for (const r of input.lines) {
      const line = lines.find((x) => x.l.productId === r.productId);
      if (!line) {
        discrepancies.push({ productId: r.productId, kind: "not_ordered", orderedMilli: 0, receivedMilli: r.qtyMilli });
        continue; // not on the order: not added to stock from this order
      }
      if (r.qtyMilli === 0) continue;
      assertQty(line.unit, r.qtyMilli);
      received.push(r);
    }
    if (!received.length) throw new AppError("VALIDATION", { fields: { lines: "nothing_received" } });
    for (const r of received) {
      const line = lines.find((x) => x.l.productId === r.productId)!.l;
      if (line.qtyReceivedMilli + r.qtyMilli > line.qtyOrderedMilli) discrepancies.push({ productId: r.productId, kind: "over", orderedMilli: line.qtyOrderedMilli, receivedMilli: line.qtyReceivedMilli + r.qtyMilli });
    }
    const [rec] = await tx.insert(purchaseReceipts).values({ poId: id, operationId: input.operationId, lines: received, discrepancies, receivedBy: ctx.userId }).returning();
    for (const r of received) {
      const line = lines.find((x) => x.l.productId === r.productId)!.l;
      const after = line.qtyReceivedMilli + r.qtyMilli;
      await tx.update(purchaseOrderLines).set({ qtyReceivedMilli: after }).where(and(eq(purchaseOrderLines.poId, id), eq(purchaseOrderLines.productId, r.productId)));
      await applyMovement(tx, { merchantId: po.merchantId, locationId: po.locationId, productId: r.productId, type: "PURCHASE", qtyMilli: r.qtyMilli, unitCostMinor: line.unitCostMinor, sourceType: "purchase_receipt", sourceId: rec!.id, operationId: `po:${rec!.id}:${r.productId}`, actorUserId: ctx.userId, guardNegative: false });
    }
    const fresh = await tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, id));
    const complete = fresh.every((l) => l.qtyReceivedMilli >= l.qtyOrderedMilli);
    const moved = await movePo(tx, ctx, po, complete ? "received" : "partially_received");
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.po_received", entityType: "purchase_order", entityId: id, requestId: ctx.requestId, metadata: { receiptId: rec!.id, lines: received.length, discrepancies } });
    await emit(tx, { shopId: ctx.shop.id, type: "PurchaseReceived", aggregateType: "purchase_order", aggregateId: id, payload: { poId: id, receiptId: rec!.id, complete, discrepancies: discrepancies.length } });
    return { ...moved, receiptId: rec!.id, discrepancies, replayed: false };
  });
}

/** Supplier payment status is a record kept by the merchant, not a payment made by KREDI. */
export async function setPaymentStatus(db: Db, ctx: MerchantContext, id: string, status: "unpaid" | "partial" | "paid") {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.approve");
  const [po] = await db.update(purchaseOrders).set({ paymentStatus: status, updatedAt: new Date() }).where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.shopId, ctx.shop.id))).returning();
  if (!po) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.po_changed", entityType: "purchase_order", entityId: id, requestId: ctx.requestId, metadata: { paymentStatus: status } });
  return po;
}

export async function purchaseOrderDetail(db: Executor, ctx: MerchantContext, id: string) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.receive");
  const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.shopId, ctx.shop.id))).limit(1);
  if (!po) throw new AppError("NOT_FOUND");
  const [lines, events, receipts] = await Promise.all([
    db.select({ productId: purchaseOrderLines.productId, name: products.name, unit: products.unit, qtyOrderedMilli: purchaseOrderLines.qtyOrderedMilli, qtyReceivedMilli: purchaseOrderLines.qtyReceivedMilli, unitCostMinor: purchaseOrderLines.unitCostMinor }).from(purchaseOrderLines).innerJoin(products, eq(products.id, purchaseOrderLines.productId)).where(eq(purchaseOrderLines.poId, id)),
    db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.poId, id)).orderBy(asc(purchaseOrderEvents.createdAt)),
    db.select().from(purchaseReceipts).where(eq(purchaseReceipts.poId, id)).orderBy(asc(purchaseReceipts.createdAt)),
  ]);
  return { ...po, lines, events, receipts };
}

export async function listPurchaseOrders(db: Executor, ctx: MerchantContext, q: { status?: PurchaseOrderStatus }) {
  await requireFeature(db, ctx, "procurement");
  await requirePermission(db, ctx, "purchase.receive");
  return db
    .select({ id: purchaseOrders.id, number: purchaseOrders.number, status: purchaseOrders.status, totalMinor: purchaseOrders.totalMinor, supplier: suppliers.name, paymentStatus: purchaseOrders.paymentStatus, approvalRequired: purchaseOrders.approvalRequired, createdAt: purchaseOrders.createdAt, expectedAt: purchaseOrders.expectedAt })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(and(eq(purchaseOrders.shopId, ctx.shop.id), q.status ? eq(purchaseOrders.status, q.status) : undefined))
    .orderBy(desc(purchaseOrders.createdAt))
    .limit(50);
}
