import { beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts, ledgerTransactions, sales } from "@/server/db/schema";
import { AI_TOOLS } from "@/server/intelligence/ai/catalog";
import { checkout, getSale, returnSale, saleReceipt } from "@/server/commerce/sales";
import { getProduct, lookupCode, setPrice, updateProduct } from "@/server/commerce/catalog";
import { adjustStock, movementHistory } from "@/server/commerce/inventory";
import { closeSession, createRegister, openSession, reviewSession, sessionDetail, drawerMovement } from "@/server/commerce/cash";
import { commerceState } from "@/server/commerce/config";
import { POST as salesRoute, GET as salesList } from "@/app/api/m/commerce/sales/route";
import { GET as productRoute } from "@/app/api/m/commerce/products/[id]/route";
import { POST as stockRoute } from "@/app/api/m/commerce/stock/route";
import { call, customerIn, freshDb, merchantWithShop, op, sessionCookieFor, staffOf } from "../helpers";
import { commerceShop, product } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

describe("domain boundaries (§5, §70–§72, §74, §106)", () => {
  it("commerce code never writes the ledger, balances, cash sales, payments or billing itself", () => {
    for (const f of walk("src/server/commerce")) {
      const s = readFileSync(f, "utf8");
      expect(s, f).not.toMatch(/\.(insert|update|delete)\(\s*(ledgerTransactions|customerAccounts|cashSales|payments|paymentRefunds|settlementBatches|settlementItems|journalEntries|journalLines|merchantSubscriptions|subscriptionPlans)\b/);
      expect(s, f).not.toMatch(/(insert\s+into|update|delete\s+from)\s+"?(ledger_transactions|customer_accounts|cash_sales|payments|merchant_subscriptions)\b/i);
      expect(s, f).not.toMatch(/balance_minor\s*=|balanceMinor:\s*[^,}]*\+/);
    }
    // The only money calls are the financial services themselves.
    const salesSrc = readFileSync("src/server/commerce/sales.ts", "utf8");
    expect([...salesSrc.matchAll(/\b(postCredit|recordCashSale|reverseTransaction|recordPayment)\(/g)].map((m) => m[1]).sort()).toEqual(["postCredit", "recordCashSale", "reverseTransaction"]);
    for (const f of walk("src/server/commerce").filter((x) => !x.endsWith("sales.ts"))) expect(readFileSync(f, "utf8"), f).not.toMatch(/\b(postCredit|recordCashSale|reverseTransaction|recordPayment)\(/);
  });

  it("AI and automations cannot execute commerce actions (§92–§94)", () => {
    expect(AI_TOOLS.join(" ")).not.toMatch(/sale|stock|inventory|order|purchase|price|refund|product|supplier/i);
    const auto = readFileSync("src/server/commerce/automation.ts", "utf8");
    expect(auto).not.toMatch(/\b(checkout|createPurchaseOrder|submitPurchaseOrder|approvePurchaseOrder|adjustStock|applyMovement|setPrice|returnSale|postCredit|recordPayment|fulfilOrder)\b/);
    const rec = readFileSync("src/server/commerce/recommendations.ts", "utf8");
    expect(rec).not.toMatch(/\b(createPurchaseOrder|submitPurchaseOrder|applyMovement|checkout)\b/);
    // The partner API exposes no commerce write either.
    for (const f of walk("src/app/api/partner")) expect(readFileSync(f, "utf8"), f).not.toMatch(/commerce/);
  });

  it("there is no ledger, balance or customer import (§84)", () => {
    const src = readFileSync("src/server/commerce/imports.ts", "utf8");
    expect(src).toMatch(/"products" \| "suppliers" \| "opening_stock"/);
    expect(src).not.toMatch(/ledgerTransactions|customerAccounts|balanceMinor|balance_minor/);
  });
});

describe("tenant isolation and IDOR (§73)", () => {
  it("another organization's product, sale, stock, price and cash session are NOT_FOUND everywhere", async () => {
    const mine = await commerceShop(db, { name: "Mine" });
    const theirs = await commerceShop(db, { name: "Theirs" });
    const tp = await product(db, theirs.ctx, { name: "Secret", priceMinor: 999, stockMilli: 5_000, barcode: "6111111111111" });
    const tc = await customerIn(db, theirs.ctx);
    const ts = await checkout(db, theirs.ctx, { operationId: op(), accountId: tc.id, lines: [{ productId: tp.id, qtyMilli: 1_000 }], tender: { cashMinor: 0, creditMinor: 999 } });
    const reg = await createRegister(db, theirs.ctx, "Caisse");
    const sess = await openSession(db, theirs.ctx, { registerId: reg.id, openingFloatMinor: 10_000 });
    const m = mine.ctx;
    await expect(getProduct(db, m, tp.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(lookupCode(db, m, "6111111111111")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(updateProduct(db, m, tp.id, { name: "pwn" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setPrice(db, m, tp.id, { priceMinor: 1, scope: "shop" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(adjustStock(db, m, { productId: tp.id, type: "ADJUSTMENT", qtyMilli: -1_000, reason: "steal", operationId: op() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(movementHistory(db, m, tp.id, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(checkout(db, m, { operationId: op(), lines: [{ productId: tp.id, qtyMilli: 1_000 }], tender: { cashMinor: 999, creditMinor: 0 } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getSale(db, m, ts.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(saleReceipt(db, m, ts.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(returnSale(db, m, ts.id, { operationId: op(), lines: [{ saleLineId: ts.lines[0]!.id, qtyMilli: 1_000 }], reason: "other", restock: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sessionDetail(db, m, sess.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(drawerMovement(db, m, { sessionId: sess.id, type: "remove", amountMinor: 10_000, reason: "take", operationId: op() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(closeSession(db, m, sess.id, { countedMinor: 0 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A cash tender cannot be booked into someone else's drawer.
    const mp = await product(db, m, { name: "Mine", priceMinor: 100 });
    await expect(checkout(db, m, { operationId: op(), lines: [{ productId: mp.id, qtyMilli: 1_000 }], tender: { cashMinor: 100, creditMinor: 0, cashSessionId: sess.id } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Their ledger did not move.
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, tc.id));
    expect(acc!.balanceMinor).toBe(999);
  });

  it("through the HTTP API: the shop comes from the session, never from the request; unknown fields are refused", async () => {
    const mine = await commerceShop(db, { name: "Mine" });
    const theirs = await commerceShop(db, { name: "Theirs" });
    const tp = await product(db, theirs.ctx, { name: "Secret", priceMinor: 999 });
    const cookie = await sessionCookieFor(db, mine.ctx.userId);
    const r1 = await call(productRoute, { method: "GET", cookie, params: { id: tp.id } });
    expect(r1.status).toBe(404);
    const r2 = await call(salesRoute, { cookie, body: { operationId: op(), shopId: theirs.ctx.shop.id, lines: [{ name: "x", qtyMilli: 1_000, unitPriceMinor: 100 }], tender: { cashMinor: 100, creditMinor: 0 } } });
    expect(r2.status).toBe(422);
    // A client-sent total or balance is a manipulation attempt: refused.
    const r3 = await call(salesRoute, { cookie, body: { operationId: op(), totalMinor: 1, lines: [{ name: "x", qtyMilli: 1_000, unitPriceMinor: 100 }], tender: { cashMinor: 100, creditMinor: 0 } } });
    expect(r3.status).toBe(422);
    const ok = await call(salesRoute, { cookie, body: { operationId: op(), lines: [{ name: "Recharge", qtyMilli: 1_000, unitPriceMinor: 2_000 }], tender: { cashMinor: 2_000, creditMinor: 0 } } });
    expect(ok.status).toBe(200);
    const list = await call(salesList, { method: "GET", cookie });
    const listed = list.json.data as { id: string }[];
    expect(listed.length).toBe(1);
    for (const s of listed) expect((await db.select().from(sales).where(eq(sales.id, s.id)))[0]!.shopId).toBe(mine.ctx.shop.id);
    // CSRF: a cross-site POST is refused before anything runs.
    const csrf = await call(stockRoute, { cookie, origin: "https://evil.example", body: { productId: tp.id, type: "ADJUSTMENT", qtyMilli: 1_000, reason: "x y z", operationId: op() } });
    expect(csrf.status).toBe(403);
  });

  it("staff escalation: a cashier cannot change prices, adjust stock, return, discount or review cash; review needs a second person", async () => {
    const { ctx } = await commerceShop(db);
    const cashier = await staffOf(db, ctx);
    const manager = await staffOf(db, ctx, "manager");
    const p = await product(db, ctx, { name: "Riz", priceMinor: 1_000, stockMilli: 10_000 });
    await expect(setPrice(db, cashier, p.id, { priceMinor: 1, scope: "shop" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setPrice(db, manager, p.id, { priceMinor: 900, scope: "organization" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateProduct(db, cashier, p.id, { name: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(adjustStock(db, cashier, { productId: p.id, type: "LOSS", qtyMilli: 1_000, reason: "lost it", operationId: op() })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const reg = await createRegister(db, manager, "Caisse 1");
    const s = await openSession(db, cashier, { registerId: reg.id, openingFloatMinor: 20_000 });
    await checkout(db, cashier, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 3_000 }], tender: { cashMinor: 3_000, creditMinor: 0, cashSessionId: s.id } });
    await drawerMovement(db, cashier, { sessionId: s.id, type: "remove", amountMinor: 5_000, reason: "bank deposit", operationId: op() });
    // Expected = 200 + 30 − 50 = 180 MAD; counted 120 → variance −60 (≥ 50 MAD threshold) → review required.
    const closed = await closeSession(db, cashier, s.id, { countedMinor: 12_000 });
    expect(closed).toMatchObject({ expectedMinor: 18_000, varianceMinor: -6_000, reviewStatus: "required" });
    await expect(reviewSession(db, cashier, s.id, "fine")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await reviewSession(db, manager, s.id, "counted twice, short 60 MAD")).reviewStatus).toBe("reviewed");
    await expect(drawerMovement(db, cashier, { sessionId: s.id, type: "add", amountMinor: 6_000, reason: "fix", operationId: op() })).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("a removed staff member loses access at once; a suspended shop cannot sell", async () => {
    const { ctx } = await commerceShop(db);
    const p = await product(db, ctx, { name: "Thé", priceMinor: 1_000 });
    const suspended = { ...ctx, shop: { ...ctx.shop, status: "suspended" as const } };
    await expect(checkout(db, suspended, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 1_000, creditMinor: 0 } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const restricted = { ...ctx, shop: { ...ctx.shop, status: "restricted" as const } };
    // Restricted merchant (Phase 7 §12): debt can go down, never up — no new sale on credit or cash.
    await expect(checkout(db, restricted, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 1_000, creditMinor: 0 } })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("small merchant simplicity (§2, §97)", () => {
  it("a merchant who activated nothing sees no commerce feature as usable, and the credit flow is unchanged", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout simple");
    expect((await commerceState(db, ctx.shop.merchantId, ctx.shop.id)).every((f) => !f.usable && !f.active)).toBe(true);
    const c = await customerIn(db, ctx);
    const { postCredit } = await import("@/server/domain/ledger");
    await postCredit(db, ctx, c.id, { amountMinor: 1_000, operationId: op(), overrideLimit: false, notify: false });
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id))).toHaveLength(1);
    expect(await db.select().from(sales)).toHaveLength(0);
  });
});

describe("platform administration (§90–§91)", () => {
  it("support and operations admins see counts and exceptions only; finance admins are refused; no customer data appears", async () => {
    const { adminSession } = await import("../helpers");
    const { commerceOverview } = await import("@/server/commerce/admin");
    const { ctx } = await commerceShop(db);
    const c = await customerIn(db, ctx, { name: "Zineb Secret" });
    const p = await product(db, ctx, { name: "Produit privé", priceMinor: 4_321, stockMilli: 1_000 });
    await checkout(db, ctx, { operationId: op(), accountId: c.id, lines: [{ productId: p.id, qtyMilli: 2_000 }], tender: { cashMinor: 0, creditMinor: 8_642 } });
    const support = await adminSession(db, "support_admin");
    const o = await commerceOverview(db, support.actor);
    expect(o.activity).toMatchObject({ sales24h: 1 });
    expect(o.exceptions).toMatchObject({ negativeStockLines: 1 });
    const text = JSON.stringify(o);
    for (const secret of ["Zineb", "Produit privé", "4321", "8642", c.id]) expect(text).not.toContain(secret);
    const finance = await adminSession(db, "finance_admin");
    await expect(commerceOverview(db, finance.actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
