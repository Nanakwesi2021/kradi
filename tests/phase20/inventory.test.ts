import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { inventoryMovements, stockLevels, stockLocations } from "@/server/db/schema";
import { adjustStock, createTransfer, createWarehouse, inventoryReconciliation, organizationLocations, receiveTransfer, recordCountLine, reviewCount, sendTransfer, shopLocation, startCount, stockList, submitCount } from "@/server/commerce/inventory";
import { checkout, returnSale } from "@/server/commerce/sales";
import { createSupplier, createPurchaseOrder, markOrdered, receivePurchaseOrder, submitPurchaseOrder } from "@/server/commerce/procurement";
import { freshDb, op, staffOf } from "../helpers";
import { commerceShop, product } from "./world";
import { setFeature } from "@/server/commerce/config";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

/** §104: opening + purchases + transfers in − sales − transfers out − loss/damage ± adjustments + returns = stock. */
async function assertInventoryInvariant(locationId: string, productId: string) {
  const [r] = rows<Record<string, string>>(
    await db.execute(sql`
      select coalesce(sum(qty_milli) filter (where type = 'OPENING_BALANCE'), 0) opening,
        coalesce(sum(qty_milli) filter (where type = 'PURCHASE'), 0) purchases,
        coalesce(sum(qty_milli) filter (where type = 'TRANSFER_IN'), 0) tin,
        coalesce(-sum(qty_milli) filter (where type = 'SALE'), 0) sales,
        coalesce(-sum(qty_milli) filter (where type = 'TRANSFER_OUT'), 0) tout,
        coalesce(-sum(qty_milli) filter (where type in ('LOSS','DAMAGE')), 0) loss,
        coalesce(sum(qty_milli) filter (where type = 'ADJUSTMENT'), 0) adj,
        coalesce(sum(qty_milli) filter (where type = 'RETURN'), 0) ret
      from inventory_movements where location_id = ${locationId} and product_id = ${productId}`),
  );
  const v = Object.fromEntries(Object.entries(r!).map(([k, x]) => [k, Number(x)]));
  const formula = v.opening! + v.purchases! + v.tin! - v.sales! - v.tout! - v.loss! + v.adj! + v.ret!;
  const [lvl] = await db.select().from(stockLevels).where(and(eq(stockLevels.locationId, locationId), eq(stockLevels.productId, productId)));
  expect(lvl?.onHandMilli ?? 0).toBe(formula);
  return formula;
}

describe("movement model and stock truth (§10–§12, §104)", () => {
  it("every change is a typed movement; the cached level always equals the formula over movements", async () => {
    const { ctx } = await commerceShop(db, { enterprise: true, features: ["pos", "inventory", "procurement"] });
    const p = await product(db, ctx, { name: "Sucre", priceMinor: 1_200, stockMilli: 20_000, costMinor: 900 });
    const loc = await shopLocation(db, ctx);
    await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 3_000 }], tender: { cashMinor: 3_600, creditMinor: 0 } });
    const s = await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 2_000 }], tender: { cashMinor: 2_400, creditMinor: 0 } });
    await returnSale(db, ctx, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 1_000 }], reason: "other", restock: true });
    await adjustStock(db, ctx, { productId: p.id, type: "DAMAGE", qtyMilli: 1_000, reason: "bag torn", operationId: op() });
    await adjustStock(db, ctx, { productId: p.id, type: "ADJUSTMENT", qtyMilli: -1_000, reason: "recounted", operationId: op() });
    const sup = await createSupplier(db, ctx, { name: "Cosumar" });
    const po = await createPurchaseOrder(db, ctx, { supplierId: sup.id, lines: [{ productId: p.id, qtyMilli: 10_000, unitCostMinor: 900 }] });
    await submitPurchaseOrder(db, ctx, po.id);
    await markOrdered(db, ctx, po.id);
    await receivePurchaseOrder(db, ctx, po.id, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 10_000 }] });
    expect(await assertInventoryInvariant(loc.id, p.id)).toBe(20_000 - 3_000 - 2_000 + 1_000 - 1_000 - 1_000 + 10_000);
    expect(await inventoryReconciliation(db, { merchantId: ctx.shop.merchantId })).toEqual([]);
  });

  it("stock cannot be overwritten: direct writes to on_hand and to movements are refused by the database", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Thé", priceMinor: 2_000, stockMilli: 5_000 });
    await expect(db.update(stockLevels).set({ onHandMilli: 99_000 }).where(eq(stockLevels.productId, p.id))).rejects.toThrow();
    await expect(db.update(inventoryMovements).set({ qtyMilli: 99_000 }).where(eq(inventoryMovements.productId, p.id))).rejects.toThrow();
    await expect(db.delete(inventoryMovements).where(eq(inventoryMovements.productId, p.id))).rejects.toThrow();
    await expect(db.delete(stockLevels).where(eq(stockLevels.productId, p.id))).rejects.toThrow();
    // A sale never disappears either.
    const s = await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 2_000, creditMinor: 0 } });
    await expect(db.execute(sql`delete from sales where id = ${s.id}`)).rejects.toThrow();
    const [lvl] = await db.select().from(stockLevels).where(eq(stockLevels.productId, p.id));
    expect(lvl!.onHandMilli).toBe(4_000);
  });

  it("manual decreases are refused below zero; a sale may go negative and reconciliation reports it (never fixes it)", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Pain", priceMinor: 150, stockMilli: 2_000 });
    await expect(adjustStock(db, ctx, { productId: p.id, type: "LOSS", qtyMilli: 3_000, reason: "x lost", operationId: op() })).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 3_000 }], tender: { cashMinor: 450, creditMinor: 0 } });
    const loc = await shopLocation(db, ctx);
    expect(await assertInventoryInvariant(loc.id, p.id)).toBe(-1_000);
    const f = await inventoryReconciliation(db, { merchantId: ctx.shop.merchantId });
    expect(f).toEqual([{ kind: "negative_stock", locationId: loc.id, productId: p.id, onHandMilli: -1_000 }]);
    expect((await stockList(db, ctx, { filter: "negative" })).items).toHaveLength(1);
  });

  it("an opening balance is allowed once, before any other movement, and needs a reason; cashiers cannot adjust", async () => {
    const { ctx } = await commerceShop(db);
    const cashier = await staffOf(db, ctx);
    const p = await product(db, ctx, { name: "Huile", priceMinor: 3_000, stockMilli: 4_000 });
    await expect(adjustStock(db, ctx, { productId: p.id, type: "OPENING_BALANCE", qtyMilli: 1_000, reason: "again", operationId: op() })).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(adjustStock(db, cashier, { productId: p.id, type: "ADJUSTMENT", qtyMilli: 1_000, reason: "found", operationId: op() })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const same = op();
    const a = await adjustStock(db, ctx, { productId: p.id, type: "ADJUSTMENT", qtyMilli: 1_000, reason: "found", operationId: same });
    const b = await adjustStock(db, ctx, { productId: p.id, type: "ADJUSTMENT", qtyMilli: 1_000, reason: "found", operationId: same });
    expect(b).toMatchObject({ movementId: a.movementId, replayed: true, onHandMilli: 5_000 });
  });
});

describe("stock counts (§14)", () => {
  it("a small difference counted by a manager is applied; a large one, or a cashier's count, waits for another reviewer", async () => {
    const { ctx } = await commerceShop(db);
    const cashier = await staffOf(db, ctx);
    const manager = await staffOf(db, ctx, "manager");
    const p = await product(db, ctx, { name: "Lait", priceMinor: 7_000, stockMilli: 10_000, costMinor: 6_000 });
    const c1 = await startCount(db, manager, {});
    await recordCountLine(db, manager, c1.id, { productId: p.id, countedMilli: 9_000, reason: "expired one" });
    const r1 = await submitCount(db, manager, c1.id);
    expect(r1).toMatchObject({ status: "approved", approvalRequired: false, adjustedLines: 1 });
    const loc = await shopLocation(db, ctx);
    expect(await assertInventoryInvariant(loc.id, p.id)).toBe(9_000);

    const c2 = await startCount(db, cashier, {});
    await recordCountLine(db, cashier, c2.id, { productId: p.id, countedMilli: 8_000 });
    const r2 = await submitCount(db, cashier, c2.id);
    expect(r2).toMatchObject({ status: "submitted", approvalRequired: true });
    expect(await assertInventoryInvariant(loc.id, p.id)).toBe(9_000);
    const r3 = await reviewCount(db, manager, c2.id, { decision: "approved", reason: "checked shelf" });
    expect(r3.adjustedLines).toBe(1);
    expect(await assertInventoryInvariant(loc.id, p.id)).toBe(8_000);

    // Value difference above the threshold (200 MAD at cost): the submitter cannot approve their own count.
    const c3 = await startCount(db, manager, {});
    await recordCountLine(db, manager, c3.id, { productId: p.id, countedMilli: 0 });
    expect(await submitCount(db, manager, c3.id)).toMatchObject({ status: "submitted", approvalRequired: true });
    await expect(reviewCount(db, manager, c3.id, { decision: "approved", reason: "self" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await reviewCount(db, ctx, c3.id, { decision: "rejected", reason: "recount" })).status).toBe("rejected");
    expect(await assertInventoryInvariant(loc.id, p.id)).toBe(8_000);
  });
});

describe("multi-location inventory (§15)", () => {
  it("transfer: out at the source on send, in at the destination on receive; a short receipt is flagged, never corrected", async () => {
    const { ctx } = await commerceShop(db);
    const wh = await createWarehouse(db, ctx, "Dépôt");
    const p = await product(db, ctx, { name: "Riz", priceMinor: 1_500, stockMilli: 10_000 });
    const floor = await shopLocation(db, ctx);
    const t = await createTransfer(db, ctx, { toLocationId: wh.id, lines: [{ productId: p.id, qtyMilli: 4_000 }] });
    expect(await assertInventoryInvariant(floor.id, p.id)).toBe(10_000);
    await sendTransfer(db, ctx, t.id);
    expect(await assertInventoryInvariant(floor.id, p.id)).toBe(6_000);
    const r = await receiveTransfer(db, ctx, t.id, { lines: [{ productId: p.id, qtyMilli: 3_000 }] });
    expect(r.discrepancy).toBe(true);
    expect(await assertInventoryInvariant(wh.id, p.id)).toBe(3_000);
    const f = await inventoryReconciliation(db, { merchantId: ctx.shop.merchantId });
    expect(f).toEqual([{ kind: "transfer_mismatch", transferId: t.id, productId: p.id, sentMilli: 4_000, receivedMilli: 3_000, outMilli: 4_000, inMilli: 3_000 }]);
    await expect(sendTransfer(db, ctx, t.id)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("another organization's locations are invisible and unusable as a destination", async () => {
    const { ctx } = await commerceShop(db, { name: "Mine" });
    const other = await commerceShop(db, { name: "Theirs" });
    const theirLoc = await shopLocation(db, other.ctx);
    const p = await product(db, ctx, { name: "Café", priceMinor: 2_000, stockMilli: 5_000 });
    await expect(createTransfer(db, ctx, { toLocationId: theirLoc.id, lines: [{ productId: p.id, qtyMilli: 1_000 }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await organizationLocations(db, ctx)).map((l) => l.id)).not.toContain(theirLoc.id);
    await expect(stockList(db, ctx, { locationId: theirLoc.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("feature activation keeps history (§99)", () => {
  it("deactivating inventory hides it; movements and levels stay intact", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Sel", priceMinor: 300, stockMilli: 7_000 });
    await setFeature(db, ctx, "inventory", "inactive");
    await expect(stockList(db, ctx, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db.select().from(inventoryMovements).where(eq(inventoryMovements.productId, p.id))).toHaveLength(1);
    // Selling while inventory is off moves no stock (no silent half-tracking).
    await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 300, creditMinor: 0 } });
    await setFeature(db, ctx, "inventory", "active");
    expect((await stockList(db, ctx, {})).items[0]!.onHandMilli).toBe(7_000);
    expect(await db.select().from(stockLocations).where(eq(stockLocations.shopId, ctx.shop.id))).toHaveLength(1);
  });
});
