import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, commerceImports, inventoryMovements, products, purchaseOrderEvents, stockLevels, suppliers } from "@/server/db/schema";
import { approvePurchaseOrder, cancelPurchaseOrder, createPurchaseOrder, createSupplier, markOrdered, purchaseOrderDetail, receivePurchaseOrder, setSupplierProduct, submitPurchaseOrder } from "@/server/commerce/procurement";
import { advanceOrder, createOrder, fulfilOrder } from "@/server/commerce/orders";
import { setPrice } from "@/server/commerce/catalog";
import { createImport, decideImport, getImport, processImports } from "@/server/commerce/imports";
import { inventoryReport, procurementReport, salesReport } from "@/server/commerce/reports";
import { setCommerceSetting } from "@/server/commerce/config";
import { checkout } from "@/server/commerce/sales";
import { shopLocation } from "@/server/commerce/inventory";
import { ledgerSum } from "@/server/domain/ledger";
import { customerIn, freshDb, op, staffOf } from "../helpers";
import { commerceShop, product } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
const ENT = { enterprise: true, features: ["pos", "inventory", "procurement", "orders", "automation", "crm", "cash"] as ("pos" | "inventory" | "procurement" | "orders" | "automation" | "crm" | "cash")[] };

describe("procurement (§31–§34, §76)", () => {
  it("small order: an owner's own submission is the approval; receiving creates PURCHASE movements and records discrepancies", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const cashier = await staffOf(db, ctx);
    const p = await product(db, ctx, { name: "Farine 25kg", priceMinor: 25_000 });
    const q = await product(db, ctx, { name: "Levure", priceMinor: 500 });
    const sup = await createSupplier(db, ctx, { name: "Moulin Atlas", leadTimeDays: 2 });
    await setSupplierProduct(db, ctx, sup.id, { productId: p.id, supplierSku: "FA-25", costMinor: 20_000 });
    const po = await createPurchaseOrder(db, ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyMilli: 10_000, unitCostMinor: 20_000 }, { productId: q.id, qtyMilli: 5_000, unitCostMinor: 300 }] });
    expect(po.totalMinor).toBe(201_500);
    expect((await submitPurchaseOrder(db, ctx, po.id)).status).toBe("approved");
    await expect(receivePurchaseOrder(db, cashier, po.id, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 10_000 }] })).rejects.toMatchObject({ code: "INVALID_STATE" });
    await markOrdered(db, ctx, po.id);
    const opId = op();
    const r1 = await receivePurchaseOrder(db, cashier, po.id, { operationId: opId, lines: [{ productId: p.id, qtyMilli: 8_000 }, { productId: "00000000-0000-4000-8000-000000000001", qtyMilli: 1_000 }] });
    expect(r1.status).toBe("partially_received");
    expect(r1.discrepancies).toEqual([{ productId: "00000000-0000-4000-8000-000000000001", kind: "not_ordered", orderedMilli: 0, receivedMilli: 1_000 }]);
    // Same delivery sent twice: applied once.
    const again = await receivePurchaseOrder(db, cashier, po.id, { operationId: opId, lines: [{ productId: p.id, qtyMilli: 8_000 }] });
    expect(again.replayed).toBe(true);
    const r2 = await receivePurchaseOrder(db, cashier, po.id, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 3_000 }, { productId: q.id, qtyMilli: 5_000 }] });
    expect(r2.status).toBe("received");
    expect(r2.discrepancies).toEqual([{ productId: p.id, kind: "over", orderedMilli: 10_000, receivedMilli: 11_000 }]);
    const loc = await shopLocation(db, ctx);
    const [lvl] = await db.select().from(stockLevels).where(and(eq(stockLevels.locationId, loc.id), eq(stockLevels.productId, p.id)));
    expect(lvl!.onHandMilli).toBe(11_000);
    const events = await db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.poId, po.id));
    expect(events.map((e) => e.toStatus)).toEqual(["draft", "submitted", "approved", "ordered", "partially_received", "received"]);
  });

  it("an order at or above the threshold needs a second approver; staff can neither create nor approve; amounts come from the order", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const manager = await staffOf(db, ctx, "manager");
    const cashier = await staffOf(db, ctx);
    const p = await product(db, ctx, { name: "Huile", priceMinor: 9_000 });
    const sup = await createSupplier(db, ctx, { name: "Lesieur" });
    await expect(createPurchaseOrder(db, cashier, { supplierId: sup.id, lines: [{ productId: p.id, qtyMilli: 1_000, unitCostMinor: 1 }] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setCommerceSetting(db, ctx, { key: "po_approval_threshold_minor", value: 100_000, scope: "organization" });
    await expect(setCommerceSetting(db, ctx, { key: "po_approval_threshold_minor", value: 10_000_000, scope: "shop" })).rejects.toMatchObject({ code: "VALIDATION" });
    const po = await createPurchaseOrder(db, manager, { supplierId: sup.id, lines: [{ productId: p.id, qtyMilli: 20_000, unitCostMinor: 8_000 }] });
    expect((await submitPurchaseOrder(db, manager, po.id)).status).toBe("submitted");
    await expect(approvePurchaseOrder(db, manager, po.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(approvePurchaseOrder(db, cashier, po.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await approvePurchaseOrder(db, ctx, po.id, "budget ok")).status).toBe("approved");
    expect((await purchaseOrderDetail(db, ctx, po.id)).approvedBy).toBe(ctx.userId);
    // The owner who CREATES a large order also needs someone else.
    const own = await createPurchaseOrder(db, ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyMilli: 20_000, unitCostMinor: 8_000 }] });
    await submitPurchaseOrder(db, ctx, own.id);
    await expect(approvePurchaseOrder(db, ctx, own.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await cancelPurchaseOrder(db, ctx, own.id, "duplicate")).status).toBe("cancelled");
    await expect(markOrdered(db, ctx, own.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("another organization's supplier and purchase order are NOT_FOUND", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const other = await commerceShop(db, { ...ENT, name: "Autre" });
    const p = await product(db, other.ctx, { name: "X", priceMinor: 100 });
    const sup = await createSupplier(db, other.ctx, { name: "Fournisseur B" });
    const po = await createPurchaseOrder(db, other.ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyMilli: 1_000, unitCostMinor: 50 }] });
    await expect(purchaseOrderDetail(db, ctx, po.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(submitPurchaseOrder(db, ctx, po.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createPurchaseOrder(db, ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyMilli: 1_000, unitCostMinor: 50 }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(receivePurchaseOrder(db, ctx, po.id, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("orders (§40–§42)", () => {
  it("placed → confirmed reserves stock; fulfilment creates a sale through checkout priced at placement; cancel releases", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const p = await product(db, ctx, { name: "Gâteau", priceMinor: 8_000, stockMilli: 5_000 });
    const c = await customerIn(db, ctx);
    const o = await createOrder(db, ctx, { operationId: op(), channel: "qr", accountId: c.id, lines: [{ productId: p.id, qtyMilli: 2_000 }] });
    expect(o.status).toBe("placed");
    await advanceOrder(db, ctx, o.id, "confirmed");
    const loc = await shopLocation(db, ctx);
    const level = async () => (await db.select().from(stockLevels).where(and(eq(stockLevels.locationId, loc.id), eq(stockLevels.productId, p.id))))[0]!;
    expect(await level()).toMatchObject({ onHandMilli: 5_000, reservedMilli: 2_000 });
    await setPrice(db, ctx, p.id, { priceMinor: 9_000, scope: "organization" });
    await advanceOrder(db, ctx, o.id, "ready");
    await expect(advanceOrder(db, ctx, o.id, "confirmed")).rejects.toMatchObject({ code: "INVALID_STATE" });
    const done = await fulfilOrder(db, ctx, o.id, { operationId: op(), tender: { cashMinor: 6_000, creditMinor: 10_000 } });
    expect(done.status).toBe("fulfilled");
    expect(done.saleId).toBeTruthy();
    expect(await level()).toMatchObject({ onHandMilli: 3_000, reservedMilli: 0 });
    expect(await ledgerSum(db, c.id)).toBe(10_000);

    const o2 = await createOrder(db, ctx, { operationId: op(), channel: "online", lines: [{ productId: p.id, qtyMilli: 1_000 }] });
    await advanceOrder(db, ctx, o2.id, "confirmed");
    expect((await level()).reservedMilli).toBe(1_000);
    await expect(advanceOrder(db, ctx, o2.id, "cancelled")).rejects.toMatchObject({ code: "VALIDATION" });
    await advanceOrder(db, ctx, o2.id, "cancelled", "customer called");
    expect(await level()).toMatchObject({ onHandMilli: 3_000, reservedMilli: 0 });
  });
});

describe("imports (§84–§87)", () => {
  it("preview → approve → chunked, resumable, idempotent processing; duplicates and errors reported, nothing overwritten", async () => {
    const { ctx } = await commerceShop(db);
    await product(db, ctx, { name: "Existant", priceMinor: 100, sku: "EX-1" });
    const csv = ["sku,name,barcode,unit,price,cost,tax_rate_percent", "EX-1,Existant bis,,piece,2,1,0", "A-1,Pomme,,kg,12.50,9,0", "A-1,Pomme dup,,kg,12,9,0", "B-2,,,piece,1,1,0", ...Array.from({ length: 450 }, (_, i) => `N-${i},Produit ${i},,piece,${i + 1},,20`)].join("\n");
    const prev = await createImport(db, ctx, { kind: "products", csv });
    expect(prev).toMatchObject({ status: "preview", totalRows: 451, errorCount: 1, duplicateCount: 2 });
    expect(await db.select().from(products).where(eq(products.merchantId, ctx.shop.merchantId))).toHaveLength(1);
    await expect(createImport(db, ctx, { kind: "products", csv })).rejects.toMatchObject({ code: "CONFLICT" });
    const manager = await staffOf(db, ctx, "manager");
    await expect(decideImport(db, manager, prev.id, "approved")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await decideImport(db, ctx, prev.id, "approved");
    // One chunk (200 rows), then "crash": progress is committed with the rows.
    await processImports(db, { maxChunks: 1 });
    expect(await getImport(db, ctx, prev.id)).toMatchObject({ status: "processing", processedRows: 200, appliedRows: 200 });
    await processImports(db);
    expect(await getImport(db, ctx, prev.id)).toMatchObject({ status: "completed", processedRows: 451, appliedRows: 451 });
    expect(await db.select().from(products).where(eq(products.merchantId, ctx.shop.merchantId))).toHaveLength(452);
    const [ex] = await db.select().from(products).where(and(eq(products.merchantId, ctx.shop.merchantId), eq(products.sku, "EX-1")));
    expect(ex!.name).toBe("Existant");
    const [apple] = await db.select().from(products).where(eq(products.sku, "A-1"));
    // Opening stock import: OPENING_BALANCE movements, idempotent per row.
    const stock = await createImport(db, ctx, { kind: "opening_stock", csv: "sku,quantity,unit_cost\nA-1,12.5,9\nN-0,4,\nZZ,1," });
    expect(stock).toMatchObject({ totalRows: 2, errorCount: 1 });
    await decideImport(db, ctx, stock.id, "approved");
    await processImports(db);
    await processImports(db);
    const mv = await db.select().from(inventoryMovements).where(eq(inventoryMovements.productId, apple!.id));
    expect(mv).toHaveLength(1);
    expect(mv[0]).toMatchObject({ type: "OPENING_BALANCE", qtyMilli: 12_500, sourceType: "import" });
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "commerce.import_changed"));
    expect(audits.length).toBeGreaterThanOrEqual(5);
    expect(await db.select().from(commerceImports)).toHaveLength(2);
  });

  it("supplier import skips existing names; there is no ledger or balance import at all", async () => {
    const { ctx } = await commerceShop(db, ENT);
    await createSupplier(db, ctx, { name: "Déjà là" });
    const i = await createImport(db, ctx, { kind: "suppliers", csv: "name,reference,contact_name,phone,email,lead_time_days\nDéjà là,,,,,\nNouveau,R1,Ali,0600000000,a@b.ma,3" });
    expect(i).toMatchObject({ totalRows: 1, duplicateCount: 1 });
    await decideImport(db, ctx, i.id, "approved");
    await processImports(db);
    expect(await db.select().from(suppliers).where(eq(suppliers.merchantId, ctx.shop.merchantId))).toHaveLength(2);
    await expect(createImport(db, ctx, { kind: "ledger" as never, csv: "a\n1" })).rejects.toBeTruthy();
  });
});

describe("reports (§52–§53)", () => {
  it("state source, scope, period and currency; refuse unbounded periods; staff cannot read them", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const cashier = await staffOf(db, ctx);
    const p = await product(db, ctx, { name: "Jus", priceMinor: 1_000, stockMilli: 10_000, costMinor: 600 });
    const c = await customerIn(db, ctx);
    await checkout(db, ctx, { operationId: op(), accountId: c.id, lines: [{ productId: p.id, qtyMilli: 3_000 }], tender: { cashMinor: 1_000, creditMinor: 2_000 } });
    const r = await salesReport(db, ctx, {});
    expect(r).toMatchObject({ currency: "MAD", scope: { shopId: ctx.shop.id }, totals: { sales: 1, totalMinor: 3_000, cashMinor: 1_000, creditMinor: 2_000 } });
    expect(r.source).toContain("sales");
    expect(r.byProduct[0]).toMatchObject({ name: "Jus", netQtyMilli: 3_000, revenueMinor: 3_000 });
    const inv = await inventoryReport(db, ctx);
    expect(inv.byLocation[0]).toMatchObject({ valueAtCostMinor: 4_200 });
    expect((await procurementReport(db, ctx, {})).byStatus).toEqual([]);
    await expect(salesReport(db, ctx, { from: "2020-01-01T00:00:00Z", to: "2026-01-01T00:00:00Z" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(salesReport(db, cashier, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
