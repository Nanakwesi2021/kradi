import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { cashSales, customerAccounts, ledgerTransactions, saleLines, sales, saleTenders, stockLevels } from "@/server/db/schema";
import { ledgerSum, recordPayment } from "@/server/domain/ledger";
import { checkout, completeDraft, cancelSale, parkSale, returnSale, saleReceipt } from "@/server/commerce/sales";
import { createPromotion, setPrice } from "@/server/commerce/catalog";
import { setFeature } from "@/server/commerce/config";
import { customerIn, freshDb, merchantWithShop, op, staffOf } from "../helpers";
import { flag } from "../phase12/world";
import { commerceShop, product } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;
async function onHand(productId: string) {
  const [l] = await db.select().from(stockLevels).where(eq(stockLevels.productId, productId));
  return l?.onHandMilli ?? 0;
}
async function counts() {
  const n = async (t: string) => rows<{ n: number }>(await db.execute(sql.raw(`select count(*)::int n from ${t}`)))[0]!.n;
  return { sales: await n("sales"), ledger: await n("ledger_transactions"), cash: await n("cash_sales"), movements: await n("inventory_movements"), tenders: await n("sale_tenders") };
}

describe("sale → payment and credit through the financial services (§20–§21, §74)", () => {
  it("mixed sale 100 = 30 cash + 70 credit: one ledger credit (70), one cash sale (30), stock moved, invariants hold", async () => {
    const { ctx } = await commerceShop(db);
    const sugar = await product(db, ctx, { name: "Sucre 1kg", priceMinor: 2_000, stockMilli: 10_000, taxRateBp: 2000 });
    const tea = await product(db, ctx, { name: "Thé 200g", priceMinor: 3_000, stockMilli: 5_000 });
    const c = await customerIn(db, ctx, { name: "Fatima" });
    const before = await counts();

    const s = await checkout(db, ctx, { operationId: op(), accountId: c.id, lines: [{ productId: sugar.id, qtyMilli: 2_000 }, { productId: tea.id, qtyMilli: 2_000 }], tender: { cashMinor: 3_000, creditMinor: 7_000 } });
    expect(s.status).toBe("completed");
    expect(s.totalMinor).toBe(10_000);
    expect(s.subtotalMinor - s.discountMinor).toBe(s.totalMinor);
    expect(s.cashMinor + s.creditMinor).toBe(s.totalMinor);
    // Tax included: 4 000 at 20 % contains 667 (half-up of 666.67).
    expect(s.lines[0]!.taxMinor).toBe(667);

    const after = await counts();
    expect(after.ledger - before.ledger).toBe(1);
    expect(after.cash - before.cash).toBe(1);
    expect(after.movements - before.movements).toBe(2);
    const credit = s.tenders.find((t) => t.method === "credit")!;
    const [tx] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, credit.ledgerTransactionId!));
    expect(tx).toMatchObject({ type: "credit", amountMinor: 7_000, source: "merchant_app", clientOperationId: expect.stringMatching(/:credit$/) });
    expect(await ledgerSum(db, c.id)).toBe(7_000);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, c.id));
    expect(acc!.balanceMinor).toBe(7_000);
    const [cash] = await db.select().from(cashSales).where(eq(cashSales.id, s.tenders.find((t) => t.method === "cash")!.cashSaleId!));
    expect(cash!.amountMinor).toBe(3_000);
    expect(await onHand(sugar.id)).toBe(8_000);
    expect(await onHand(tea.id)).toBe(3_000);

    const r = await saleReceipt(db, ctx, s.id);
    expect(r).toMatchObject({ totalMinor: 10_000, cashMinor: 3_000, creditMinor: 7_000, balanceAfterMinor: 7_000, customer: "Fatima" });
    expect(r.lines).toHaveLength(2);
  });

  it("a refused credit (limit) rolls back the whole sale: no sale, no cash, no stock, no ledger row", async () => {
    const { ctx } = await commerceShop(db, { limit: 5_000 });
    const p = await product(db, ctx, { name: "Huile 5L", priceMinor: 9_000, stockMilli: 3_000 });
    const c = await customerIn(db, ctx);
    const before = await counts();
    await expect(checkout(db, ctx, { operationId: op(), accountId: c.id, lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 1_000, creditMinor: 8_000 } })).rejects.toMatchObject({ code: "CREDIT_LIMIT_EXCEEDED" });
    expect(await counts()).toEqual(before);
    expect(await onHand(p.id)).toBe(3_000);
    expect(await ledgerSum(db, c.id)).toBe(0);
  });

  it("is idempotent: a retry returns the same sale and no second financial effect; another cart under the same id is refused", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Lait", priceMinor: 700, stockMilli: 20_000 });
    const c = await customerIn(db, ctx);
    const input = { operationId: op(), accountId: c.id, lines: [{ productId: p.id, qtyMilli: 3_000 }], tender: { cashMinor: 0, creditMinor: 2_100 } };
    const a = await checkout(db, ctx, input);
    const mid = await counts();
    const b = await checkout(db, ctx, input);
    expect(b.id).toBe(a.id);
    expect(b.replayed).toBe(true);
    expect(await counts()).toEqual(mid);
    expect(await ledgerSum(db, c.id)).toBe(2_100);
    await expect(checkout(db, ctx, { ...input, lines: [{ productId: p.id, qtyMilli: 4_000 }], tender: { cashMinor: 0, creditMinor: 2_800 } })).rejects.toMatchObject({ code: "IDEMPOTENCY_MISMATCH" });
  });

  it("tenders must add up to the total, credit needs a customer, and another shop's customer is NOT_FOUND", async () => {
    const { ctx } = await commerceShop(db);
    const other = await merchantWithShop(db, "Autre");
    const stranger = await customerIn(db, other.ctx);
    const p = await product(db, ctx, { name: "Pain", priceMinor: 150 });
    await expect(checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 100, creditMinor: 0 } })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 0, creditMinor: 150 } })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(checkout(db, ctx, { operationId: op(), accountId: stranger.id, lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 0, creditMinor: 150 } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await ledgerSum(db, stranger.id)).toBe(0);
  });
});

describe("pricing, discounts and promotions are decided on the server (§8–§9, §45–§46)", () => {
  it("a cashier cannot set a price or a discount; a past sale keeps the price it was sold at", async () => {
    const { ctx } = await commerceShop(db);
    const cashier = await staffOf(db, ctx, "staff");
    const p = await product(db, ctx, { name: "Café", priceMinor: 2_500 });
    await expect(checkout(db, cashier, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000, unitPriceMinor: 100 }], tender: { cashMinor: 100, creditMinor: 0 } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(checkout(db, cashier, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000, discountMinor: 500 }], tender: { cashMinor: 2_000, creditMinor: 0 } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const s = await checkout(db, cashier, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 2_500, creditMinor: 0 } });
    await setPrice(db, ctx, p.id, { priceMinor: 3_000, scope: "organization", reason: "supplier price up" });
    const later = await checkout(db, cashier, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 3_000, creditMinor: 0 } });
    expect(later.lines[0]!.unitPriceMinor).toBe(3_000);
    const [old] = await db.select().from(saleLines).where(eq(saleLines.saleId, s.id));
    expect(old!.unitPriceMinor).toBe(2_500);
    // Sale lines cannot be rewritten (trigger).
    await expect(db.update(saleLines).set({ unitPriceMinor: 1 }).where(eq(saleLines.saleId, s.id))).rejects.toThrow();
  });

  it("a shop price beats the organization price; a promo price beats the regular one only inside its window", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Farine", priceMinor: 1_000 });
    await setPrice(db, ctx, p.id, { priceMinor: 900, scope: "shop" });
    const a = await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 900, creditMinor: 0 } });
    expect(a.lines[0]!.unitPriceMinor).toBe(900);
    await setPrice(db, ctx, p.id, { priceMinor: 800, scope: "shop", kind: "promo", effectiveTo: new Date(Date.now() + 86_400_000).toISOString() });
    const b = await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 800, creditMinor: 0 } });
    expect(b.lines[0]!.unitPriceMinor).toBe(800);
  });

  it("a manager's discount is capped (20 % by default) and recorded per line; promotions cannot be combined with it and respect their usage limit", async () => {
    const { ctx } = await commerceShop(db);
    const manager = await staffOf(db, ctx, "manager");
    const p = await product(db, ctx, { name: "Riz", priceMinor: 5_000 });
    await expect(checkout(db, manager, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], cartDiscountMinor: 1_500, tender: { cashMinor: 3_500, creditMinor: 0 } })).rejects.toMatchObject({ code: "VALIDATION" });
    const s = await checkout(db, manager, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], cartDiscountMinor: 1_000, tender: { cashMinor: 4_000, creditMinor: 0 } });
    expect(s.lines[0]).toMatchObject({ discountMinor: 1_000, discountSource: "manual", lineTotalMinor: 4_000 });
    const promo = await createPromotion(db, ctx, { name: "-10%", kind: "percent_cart", percentBp: 1_000, startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(), usageLimit: 1, scope: "shop" });
    await expect(checkout(db, manager, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], promotionId: promo.id, cartDiscountMinor: 100, tender: { cashMinor: 4_400, creditMinor: 0 } })).rejects.toMatchObject({ code: "VALIDATION" });
    const withPromo = await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], promotionId: promo.id, tender: { cashMinor: 4_500, creditMinor: 0 } });
    expect(withPromo.lines[0]).toMatchObject({ discountMinor: 500, discountSource: "promotion" });
    await expect(checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], promotionId: promo.id, tender: { cashMinor: 4_500, creditMinor: 0 } })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("weighed goods are priced per thousandth with half-up rounding; whole units must be whole", async () => {
    const { ctx } = await commerceShop(db);
    const olives = await product(db, ctx, { name: "Olives", priceMinor: 3_333, unit: "kg" });
    const s = await checkout(db, ctx, { operationId: op(), lines: [{ productId: olives.id, qtyMilli: 1_250 }], tender: { cashMinor: 4_166, creditMinor: 0 } });
    expect(s.totalMinor).toBe(4_166); // 3 333 × 1.25 = 4 166.25 → 4 166
    const bread = await product(db, ctx, { name: "Pain", priceMinor: 150 });
    await expect(checkout(db, ctx, { operationId: op(), lines: [{ productId: bread.id, qtyMilli: 1_500 }], tender: { cashMinor: 225, creditMinor: 0 } })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("returns go back through the ledger service (§43–§44)", () => {
  it("partial then full return of a credit sale: reversal + replacement in the ledger, balance follows, stock comes back", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Savon", priceMinor: 1_000, stockMilli: 10_000 });
    const c = await customerIn(db, ctx);
    const s = await checkout(db, ctx, { operationId: op(), accountId: c.id, lines: [{ productId: p.id, qtyMilli: 4_000 }], tender: { cashMinor: 0, creditMinor: 4_000 } });
    expect(await onHand(p.id)).toBe(6_000);
    const r1 = await returnSale(db, ctx, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 1_000 }], reason: "customer_changed_mind", restock: true });
    expect(r1.status).toBe("partially_returned");
    expect(r1.returns[0]).toMatchObject({ totalMinor: 1_000, creditReducedMinor: 1_000, cashRefundedMinor: 0 });
    expect(await ledgerSum(db, c.id)).toBe(3_000);
    const types = (await db.select({ t: ledgerTransactions.type, a: ledgerTransactions.amountMinor }).from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id))).map((x) => `${x.t}:${x.a}`).sort();
    expect(types).toEqual(["credit:3000", "credit:4000", "reversal:4000"]);
    expect(await onHand(p.id)).toBe(7_000);
    const r2 = await returnSale(db, ctx, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 3_000 }], reason: "damaged", restock: false });
    expect(r2.status).toBe("returned");
    expect(await ledgerSum(db, c.id)).toBe(0);
    // Not resellable: returned then recorded as damaged, so stock stays at 7.
    expect(await onHand(p.id)).toBe(7_000);
    await expect(returnSale(db, ctx, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 1_000 }], reason: "other", restock: true })).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("mixed sale: the refund reduces the debt first; once the customer has repaid, the refund is cash and the balance never goes negative", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Gaz", priceMinor: 5_000 });
    const c = await customerIn(db, ctx);
    const s = await checkout(db, ctx, { operationId: op(), accountId: c.id, lines: [{ productId: p.id, qtyMilli: 2_000 }], tender: { cashMinor: 3_000, creditMinor: 7_000 } });
    await recordPayment(db, ctx, c.id, { amountMinor: 6_000, method: "cash", operationId: op(), notify: false });
    expect(await ledgerSum(db, c.id)).toBe(1_000);
    const r = await returnSale(db, ctx, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 1_000 }], reason: "wrong_item", restock: true });
    expect(r.returns[0]).toMatchObject({ totalMinor: 5_000, creditReducedMinor: 1_000, cashRefundedMinor: 4_000 });
    expect(await ledgerSum(db, c.id)).toBe(0);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, c.id));
    expect(acc!.balanceMinor).toBe(0);
  });

  it("a cash sale return refunds cash only and never touches the ledger; a cashier cannot return", async () => {
    const { ctx } = await commerceShop(db);
    const cashier = await staffOf(db, ctx, "staff");
    const p = await product(db, ctx, { name: "Eau", priceMinor: 600 });
    const s = await checkout(db, cashier, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 2_000 }], tender: { cashMinor: 1_200, creditMinor: 0 } });
    await expect(returnSale(db, cashier, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 1_000 }], reason: "other", restock: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const before = await counts();
    const r = await returnSale(db, ctx, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 2_000 }], reason: "other", restock: true });
    expect(r.returns[0]).toMatchObject({ creditReducedMinor: 0, cashRefundedMinor: 1_200 });
    expect((await counts()).ledger).toBe(before.ledger);
  });

  it("rounding: three returns of one unit each give back exactly the line total", async () => {
    const { ctx } = await commerceShop(db);
    const manager = await staffOf(db, ctx, "manager");
    const p = await product(db, ctx, { name: "Bougie", priceMinor: 1_000 });
    const s = await checkout(db, manager, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 3_000 }], cartDiscountMinor: 100, tender: { cashMinor: 2_900, creditMinor: 0 } });
    let refunded = 0;
    for (let i = 0; i < 3; i++) {
      const r = await returnSale(db, manager, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 1_000 }], reason: "other", restock: true });
      refunded = r.returnedMinor;
    }
    expect(refunded).toBe(2_900);
  });
});

describe("lifecycle and activation (§18, §97–§99)", () => {
  it("draft → completed or cancelled; a completed sale cannot be cancelled", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Biscuit", priceMinor: 300, stockMilli: 10_000 });
    const d = await parkSale(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 2_000 }] });
    expect(d.status).toBe("draft");
    expect(await onHand(p.id)).toBe(10_000);
    const done = await completeDraft(db, ctx, d.id, { cashMinor: 600, creditMinor: 0 });
    expect(done.status).toBe("completed");
    expect(await onHand(p.id)).toBe(8_000);
    await expect(cancelSale(db, ctx, d.id, "oops")).rejects.toMatchObject({ code: "INVALID_STATE" });
    const d2 = await parkSale(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }] });
    expect((await cancelSale(db, ctx, d2.id, "customer left")).status).toBe("cancelled");
    await expect(completeDraft(db, ctx, d2.id, { cashMinor: 300, creditMinor: 0 })).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("commerce is invisible until enabled AND activated; deactivating keeps every record", async () => {
    const plain = await merchantWithShop(db, "Simple");
    const c = await customerIn(db, plain.ctx);
    await expect(checkout(db, plain.ctx, { operationId: op(), accountId: c.id, lines: [{ name: "x", qtyMilli: 1_000, unitPriceMinor: 100 }], tender: { cashMinor: 0, creditMinor: 100 } })).rejects.toMatchObject({ code: "FORBIDDEN", details: { reason: "feature_not_active" } });
    await flag(db, "commerce_os", true);
    await expect(checkout(db, plain.ctx, { operationId: op(), lines: [{ name: "x", qtyMilli: 1_000, unitPriceMinor: 100 }], tender: { cashMinor: 100, creditMinor: 0 } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setFeature(db, plain.ctx, "pos", "active");
    const s = await checkout(db, plain.ctx, { operationId: op(), lines: [{ name: "Recharge", qtyMilli: 1_000, unitPriceMinor: 2_000 }], tender: { cashMinor: 2_000, creditMinor: 0 } });
    await setFeature(db, plain.ctx, "pos", "inactive");
    const [kept] = await db.select().from(sales).where(eq(sales.id, s.id));
    expect(kept!.status).toBe("completed");
    expect(await db.select().from(saleTenders).where(and(eq(saleTenders.saleId, s.id)))).toHaveLength(1);
    await expect(checkout(db, plain.ctx, { operationId: op(), lines: [{ name: "x", qtyMilli: 1_000, unitPriceMinor: 100 }], tender: { cashMinor: 100, creditMinor: 0 } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Staff cannot activate.
    const staff = await staffOf(db, plain.ctx);
    await expect(setFeature(db, staff, "pos", "active")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
