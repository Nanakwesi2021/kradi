import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { commerceTasks, sales, stockLevels, syncOperations } from "@/server/db/schema";
import { schemas } from "@/lib/validation";
import { ledgerSum } from "@/server/domain/ledger";
import { customerIn, freshDb, op, sessionCookieFor } from "../helpers";
import { device, makeOp, serverTransport, type Chaos } from "../phase6/kit";
import { commerceShop, product } from "./world";
import type { MerchantContext } from "@/server/auth/context";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const sale = (ctx: MerchantContext, body: Record<string, unknown>, extra: { accountId?: string; dependsOn?: string; deviceId?: string } = {}) => makeOp(ctx, "sale", { ...extra, body: { operationId: op(), ...body } });
const counts = async () =>
  ((await db.execute(sql`select (select count(*) from sales)::int s, (select count(*) from ledger_transactions)::int l, (select count(*) from cash_sales)::int c, (select count(*) from inventory_movements)::int m`)) as unknown as { rows: { s: number; l: number; c: number; m: number }[] }).rows[0]!;

describe("offline POS (§16, §61–§64)", () => {
  it("a sale recorded offline is posted once, through checkout and the financial services, with the device's time", async () => {
    const { ctx } = await commerceShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const p = await product(db, ctx, { name: "Pain", priceMinor: 150, stockMilli: 50_000 });
    const c = await customerIn(db, ctx);
    const d = device(ctx, serverTransport(() => cookie));
    const o = sale(ctx, { lines: [{ productId: p.id, qtyMilli: 4_000 }], tender: { cashMinor: 200, creditMinor: 400 } }, { accountId: c.id });
    await d.add(o);
    expect(await d.sync()).toMatchObject({ status: "done", synced: 1, conflicts: 0 });
    const after = await d.get(o.operationId);
    expect(after.result?.saleId).toBeTruthy();
    const [s] = await db.select().from(sales).where(eq(sales.id, after.result!.saleId!));
    expect(s).toMatchObject({ source: "offline_sync", status: "completed", totalMinor: 600, cashMinor: 200, creditMinor: 400 });
    expect(s!.clientRecordedAt).toBeTruthy();
    expect(await ledgerSum(db, c.id)).toBe(400);
    const [rec] = await db.select().from(syncOperations).where(eq(syncOperations.operationId, o.operationId));
    expect(rec).toMatchObject({ status: "applied", kind: "sale" });
  });

  it("answer lost, duplicated delivery, a second device replaying the same queue: ONE sale, ONE credit, ONE cash sale, ONE stock movement", async () => {
    const { ctx } = await commerceShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const p = await product(db, ctx, { name: "Lait", priceMinor: 700, stockMilli: 50_000 });
    const c = await customerIn(db, ctx);
    let chaos: Chaos = { dropAfter: true, duplicate: true };
    const d1 = device(ctx, serverTransport(() => cookie, () => chaos), { deviceId: "devicepos001" });
    const o = sale(ctx, { lines: [{ productId: p.id, qtyMilli: 2_000 }], tender: { cashMinor: 400, creditMinor: 1_000 } }, { accountId: c.id, deviceId: "devicepos001" });
    await d1.add(o);
    const before = await counts();
    expect((await d1.sync()).status).toBe("stopped");
    chaos = {};
    expect(await d1.sync()).toMatchObject({ synced: 1 });
    // The same operation arrives again from a second device (restored backup).
    const d2 = device(ctx, serverTransport(() => cookie), { deviceId: "devicepos002" });
    await d2.add({ ...o, deviceId: "devicepos002" });
    expect(await d2.sync()).toMatchObject({ synced: 1 });
    const after = await counts();
    expect([after.s - before.s, after.l - before.l, after.c - before.c, after.m - before.m]).toEqual([1, 1, 1, 1]);
    expect(await ledgerSum(db, c.id)).toBe(1_000);
  });

  it("a sale whose credit is refused now stays on the device as a conflict (never lost) and nothing is posted", async () => {
    const { ctx } = await commerceShop(db, { limit: 1_000 });
    const cookie = await sessionCookieFor(db, ctx.userId);
    const p = await product(db, ctx, { name: "Gaz", priceMinor: 5_000, stockMilli: 10_000 });
    const c = await customerIn(db, ctx);
    const d = device(ctx, serverTransport(() => cookie));
    const o = sale(ctx, { lines: [{ productId: p.id, qtyMilli: 1_000 }], tender: { cashMinor: 0, creditMinor: 5_000 } }, { accountId: c.id });
    await d.add(o);
    const before = await counts();
    expect(await d.sync()).toMatchObject({ conflicts: 1 });
    expect((await d.get(o.operationId)).state).toBe("conflict");
    expect(await counts()).toEqual(before);
    const [rec] = await db.select().from(syncOperations).where(eq(syncOperations.operationId, o.operationId));
    expect(rec).toMatchObject({ status: "rejected", errorCode: "CREDIT_LIMIT_EXCEEDED" });
    expect(rec!.payload).toBeTruthy(); // kept server-side too, for an operator retry
  });

  it("a sale depending on a customer created offline waits for it; stock may go negative; a different device price is accepted and flagged", async () => {
    const { ctx } = await commerceShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const p = await product(db, ctx, { name: "Œufs", priceMinor: 150, stockMilli: 2_000 });
    const d = device(ctx, serverTransport(() => cookie));
    const create = makeOp(ctx, "createCustomer", { body: { name: "Nouveau Client", phone: "+212612345678", notify: false } });
    const o = sale(ctx, { lines: [{ productId: p.id, qtyMilli: 3_000, unitPriceMinor: 140 }], tender: { cashMinor: 0, creditMinor: 420 } }, { dependsOn: create.operationId });
    await d.add(create, o);
    expect(await d.sync()).toMatchObject({ synced: 2, conflicts: 0 });
    const res = await d.get(o.operationId);
    const [s] = await db.select().from(sales).where(eq(sales.id, res.result!.saleId!));
    expect(s!.totalMinor).toBe(420);
    const [lvl] = await db.select().from(stockLevels).where(eq(stockLevels.productId, p.id));
    expect(lvl!.onHandMilli).toBe(-1_000);
    const alerts = await db.select().from(commerceTasks).where(eq(commerceTasks.title, "offline_price_difference"));
    expect(alerts).toHaveLength(1);
  });

  it("an older device (protocol 2) cannot send a sale operation; its queue is not converted", () => {
    const body = { protocol: 2, operations: [{ kind: "sale", body: { operationId: op(), lines: [{ name: "x", qtyMilli: 1_000, unitPriceMinor: 100 }], tender: { cashMinor: 100, creditMinor: 0 } } }] };
    expect(schemas.sync.safeParse(body).success).toBe(false);
    expect(schemas.sync.safeParse({ ...body, protocol: 3 }).success).toBe(true);
  });
});
