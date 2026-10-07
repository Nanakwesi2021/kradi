import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, automationRuns, automations, commerceTasks, customerNotes, domainEvents, purchaseOrders, stockLevels } from "@/server/db/schema";
import { addNote, addTag, customer360, deleteNote, looksLikeBlacklist, segmentMembers } from "@/server/commerce/crm";
import { createAutomation, detectLowStock, MAX_DEPTH, runAutomations, setAutomationStatus } from "@/server/commerce/automation";
import { acceptSuggestion, reorderSuggestions } from "@/server/commerce/recommendations";
import { createSupplier, setSupplierProduct } from "@/server/commerce/procurement";
import { checkout } from "@/server/commerce/sales";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { customerIn, freshDb, merchantWithShop, op, staffOf } from "../helpers";
import { commerceShop, product } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
const ENT = { enterprise: true, features: ["pos", "inventory", "procurement", "orders", "automation", "crm", "cash"] as ("pos" | "inventory" | "procurement" | "orders" | "automation" | "crm" | "cash")[] };

describe("CRM (§26–§30)", () => {
  it("notes and tags serve the customer; blacklist wording is refused and audited; deletion hides and is audited", async () => {
    const { ctx } = await commerceShop(db);
    const c = await customerIn(db, ctx);
    const n = await addNote(db, ctx, c.id, { category: "delivery", body: "Livrer après 18h, 2e étage" });
    expect(await addTag(db, ctx, c.id, "Fidèle")).toEqual(["fidele"]);
    for (const bad of ["Mauvais payeur, ne pas faire crédit", "blacklist", "ما تسلفوش", "voleur", "No more credit for him"]) {
      await expect(addNote(db, ctx, c.id, { category: "general", body: bad })).rejects.toMatchObject({ code: "VALIDATION" });
      expect(looksLikeBlacklist(bad)).toBe(true);
    }
    await expect(addTag(db, ctx, c.id, "liste noire")).rejects.toMatchObject({ code: "VALIDATION" });
    expect(looksLikeBlacklist("Préfère le thé vert")).toBe(false);
    const rejected = await db.select().from(auditLogs).where(eq(auditLogs.action, "commerce.customer_note_rejected"));
    expect(rejected).toHaveLength(6);
    // Rejected text is never stored, not even in the audit log.
    expect(JSON.stringify(rejected.map((r) => r.metadata))).not.toContain("payeur");
    await deleteNote(db, ctx, c.id, n.id);
    const [kept] = await db.select().from(customerNotes).where(eq(customerNotes.id, n.id));
    expect(kept!.deletedAt).toBeTruthy();
    await expect(db.delete(customerNotes).where(eq(customerNotes.id, n.id))).rejects.toThrow();
  });

  it("customer 360: sections by role; credit only for roles that see totals; another shop's customer is NOT_FOUND", async () => {
    const { ctx } = await commerceShop(db);
    const cashier = await staffOf(db, ctx);
    const c = await customerIn(db, ctx, { name: "Amina" });
    await postCredit(db, ctx, c.id, { amountMinor: 5_000, operationId: op(), overrideLimit: false, notify: false });
    await addNote(db, ctx, c.id, { category: "service", body: "Managers only note", visibility: "managers" });
    await addNote(db, cashier, c.id, { category: "preference", body: "Aime le pain complet" });
    const full = await customer360(db, ctx, c.id);
    expect(full.credit?.balanceMinor).toBe(5_000);
    expect(full.interactions).toHaveLength(2);
    expect(full.profile.segments).toContain("outstanding_balance");
    const limited = await customer360(db, cashier, c.id);
    expect(limited).not.toHaveProperty("credit");
    expect(limited.interactions).toHaveLength(1);
    expect(limited.profile.segments).not.toContain("outstanding_balance");
    expect(limited.profile).not.toHaveProperty("phone");
    const other = await merchantWithShop(db, "Ailleurs");
    const stranger = await customerIn(db, other.ctx);
    await expect(customer360(db, ctx, stranger.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(addNote(db, ctx, stranger.id, { category: "general", body: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("segments are behaviour in this shop; balance segments need totals.read", async () => {
    const { ctx } = await commerceShop(db);
    const cashier = await staffOf(db, ctx);
    const a = await customerIn(db, ctx, { name: "A" });
    const b = await customerIn(db, ctx, { name: "B" });
    await postCredit(db, ctx, a.id, { amountMinor: 1_000, operationId: op(), overrideLimit: false, notify: false });
    await postCredit(db, ctx, b.id, { amountMinor: 1_000, operationId: op(), overrideLimit: false, notify: false });
    await recordPayment(db, ctx, b.id, { amountMinor: 1_000, method: "cash", operationId: op(), notify: false });
    expect((await segmentMembers(db, ctx, "outstanding_balance")).items.map((x) => x.id)).toEqual([a.id]);
    expect((await segmentMembers(db, ctx, "recently_repaid")).items.map((x) => x.id)).toEqual([b.id]);
    expect((await segmentMembers(db, cashier, "new")).items).toHaveLength(2);
    await expect(segmentMembers(db, cashier, "outstanding_balance")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("automation (§55–§57, §88)", () => {
  it("a trigger creates a task, once per event; runs are recorded; actions never touch money, stock or orders", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const p = await product(db, ctx, { name: "Café", priceMinor: 5_000, stockMilli: 10_000 });
    const auto = await createAutomation(db, ctx, { name: "Big sale", trigger: "sale_completed", action: "notify_team", conditions: { minTotalMinor: 10_000 } });
    await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 5_000, creditMinor: 0 } });
    await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 3_000 }], tender: { cashMinor: 15_000, creditMinor: 0 } });
    const money = async () => (await db.execute(sql`select (select count(*) from ledger_transactions)::int l, (select count(*) from cash_sales)::int c, (select count(*) from inventory_movements)::int m, (select count(*) from purchase_orders)::int p`)) as unknown as { rows: unknown[] };
    const before = (await money()).rows;
    const r = await runAutomations(db);
    expect(r.runs).toBe(1);
    await runAutomations(db);
    const runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, auto.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "succeeded", trigger: "sale_completed", attempt: 1 });
    expect(runs[0]!.durationMs).toBeGreaterThanOrEqual(0);
    const tasks = await db.select().from(commerceTasks).where(eq(commerceTasks.automationId, auto.id));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.kind).toBe("alert");
    expect((await money()).rows).toEqual(before);
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
  });

  it("loop protection: events from an automation context and events past the max depth are skipped; rate limit applies; paused runs nothing", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const c = await customerIn(db, ctx);
    const a = await createAutomation(db, ctx, { name: "Balance", trigger: "large_outstanding_balance", action: "create_task", conditions: { minBalanceMinor: 100 }, maxRunsPerHour: 2 });
    for (let i = 0; i < 4; i++) await postCredit(db, ctx, c.id, { amountMinor: 1_000, operationId: op(), overrideLimit: false, notify: false });
    // Two crafted events: one carries an automation correlation id, one is past the depth limit.
    await db.insert(domainEvents).values({ shopId: ctx.shop.id, type: "BalanceUpdated", aggregateType: "customer_account", aggregateId: c.id, payload: { balanceAfterMinor: 9_999 }, correlationId: `automation:${a.id}` });
    await db.insert(domainEvents).values({ shopId: ctx.shop.id, type: "BalanceUpdated", aggregateType: "customer_account", aggregateId: c.id, payload: { balanceAfterMinor: 9_999, automationDepth: MAX_DEPTH } });
    await runAutomations(db);
    const runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, a.id));
    const reasons = runs.map((r) => (r.status === "succeeded" ? "ok" : String((r.result as { reason?: string }).reason))).sort();
    expect(reasons).toEqual(["loop", "max_depth", "ok", "ok", "rate_limited", "rate_limited"]);
    await setAutomationStatus(db, ctx, a.id, "paused");
    await postCredit(db, ctx, c.id, { amountMinor: 1_000, operationId: op(), overrideLimit: false, notify: false });
    await runAutomations(db);
    expect(await db.select().from(automationRuns).where(eq(automationRuns.automationId, a.id))).toHaveLength(6);
    const cashier = await staffOf(db, ctx);
    await expect(createAutomation(db, cashier, { name: "x", trigger: "sale_completed", action: "create_task" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createAutomation(db, ctx, { name: "x", trigger: "sale_completed", action: "place_order" as never })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await db.select().from(automations).where(eq(automations.shopId, ctx.shop.id))).toHaveLength(1);
  });
});

describe("intelligence: low stock and reorder estimates (§47–§50, §92–§93)", () => {
  it("low stock raises one alert per product per day; a reorder suggestion is an estimate and only ever becomes a task", async () => {
    const { ctx } = await commerceShop(db, ENT);
    const p = await product(db, ctx, { name: "Lait", priceMinor: 700, stockMilli: 40_000, lowStockMilli: 10_000 });
    const sup = await createSupplier(db, ctx, { name: "Centrale", leadTimeDays: 2 });
    await setSupplierProduct(db, ctx, sup.id, { productId: p.id, costMinor: 550 });
    expect((await reorderSuggestions(db, ctx)).items[0]).toMatchObject({ status: "insufficient_data", label: "estimate" });
    for (let i = 0; i < 6; i++) await checkout(db, ctx, { operationId: op(), lines: [{ productId: p.id, qtyMilli: 5_000 }], tender: { cashMinor: 3_500, creditMinor: 0 } });
    // History: backdate the movements over 10 days (fixture; the immutability trigger is disabled for this statement only).
    await db.execute(sql`alter table inventory_movements disable trigger inventory_movements_immutable`);
    await db.execute(sql`update inventory_movements set created_at = now() - make_interval(days => (abs(hashtext(id::text)) % 10) + 1), occurred_at = now() - make_interval(days => (abs(hashtext(id::text)) % 10) + 1) where product_id = ${p.id} and type = 'SALE'`);
    await db.execute(sql`update inventory_movements set created_at = now() - interval '12 days' where product_id = ${p.id} and type = 'OPENING_BALANCE'`);
    await db.execute(sql`alter table inventory_movements enable trigger inventory_movements_immutable`);
    const s = (await reorderSuggestions(db, ctx)).items[0]!;
    expect(s).toMatchObject({ status: "reorder", label: "estimate", supplier: { id: sup.id, costMinor: 550 } });
    expect(s.basis).toMatch(/sold in/);
    expect(s.suggestedQtyMilli! % 1_000).toBe(0);
    expect((await detectLowStock(db)).created).toBe(1);
    expect((await detectLowStock(db)).created).toBe(0);
    const acc = await acceptSuggestion(db, ctx, p.id);
    expect(acc.created).toBe(true);
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    const [lvl] = await db.select().from(stockLevels).where(eq(stockLevels.productId, p.id));
    expect(lvl!.onHandMilli).toBe(10_000);
    const low = await db.select().from(commerceTasks).where(and(eq(commerceTasks.shopId, ctx.shop.id), eq(commerceTasks.title, "low_stock")));
    expect(low).toHaveLength(1);
  });
});

describe("data subject access (§78)", () => {
  it("the customer's own export includes the notes, tags and purchases shops recorded about them; the shop's export includes its sales", async () => {
    const { customerExport, merchantExport } = await import("@/server/network/portability");
    const { actorFor } = await import("../helpers");
    const { ctx } = await commerceShop(db);
    const phone = "+212612340001";
    const c = await customerIn(db, ctx, { name: "Hind", phone });
    const p = await product(db, ctx, { name: "Thé", priceMinor: 2_000 });
    await checkout(db, ctx, { operationId: op(), accountId: c.id, lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 0, creditMinor: 2_000 } });
    await addTag(db, ctx, c.id, "vip");
    await addNote(db, ctx, c.id, { category: "delivery", body: "Sonner deux fois" });
    const mine = await customerExport(db, await actorFor(db, phone));
    expect(mine.format).toBe("kredi-customer-export/2");
    expect(mine.accounts[0]).toMatchObject({ tags: ["vip"], purchases: [expect.objectContaining({ totalMinor: 2_000 })], notes: [expect.objectContaining({ body: "Sonner deux fois" })] });
    const shop = await merchantExport(db, ctx);
    expect(shop.format).toBe("kredi-merchant-export/2");
    expect(shop.sales).toHaveLength(1);
    expect(shop.saleLines).toHaveLength(1);
  });
});
