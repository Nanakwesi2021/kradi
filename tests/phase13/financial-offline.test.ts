import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { ledgerTransactions, syncDevices } from "@/server/db/schema";
import { postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { runReconciliation } from "@/server/domain/reconciliation";
import { orgReport } from "@/server/org/reports";
import { offboard, transferStaff } from "@/server/org/members";
import { toTransportResult } from "@/client/offline/transport";
import { customerIn, freshDb, grantAdmin, nextPhone, op, sessionCookieFor, actorFor } from "../helpers";
import { credit as creditOp, device, payment as paymentOp, serverTransport } from "../phase6/kit";
import { asShop, moneyFingerprint, orgMember, orgWorld, shopStaff } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });
const pay = (amountMinor: number) => ({ amountMinor, method: "cash" as const, operationId: op(), notify: false });
const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

describe("cross-shop ledger isolation and aggregation (§32–§33, §70)", () => {
  it("credit, payment and reversal in shop A never touch shop B; same person has two independent accounts", async () => {
    const w = await orgWorld(db);
    const phone = nextPhone();
    const a = await customerIn(db, w.ctxA, { name: "Omar", phone });
    const b = await customerIn(db, w.ctxB, { name: "Omar", phone });
    await postCredit(db, w.ctxB, b.id, credit(7_000));
    const before = rows<{ shop_id: string; n: number; s: string }>(await db.execute(sql`select shop_id, count(*)::int n, sum(effect_minor)::text s from ledger_transactions where shop_id = ${w.shopB} group by shop_id`));
    await postCredit(db, w.ctxA, a.id, credit(10_000));
    const p = await recordPayment(db, w.ctxA, a.id, pay(3_000));
    await reverseTransaction(db, w.ctxA, p.transaction.id, { reason: "wrong_amount", operationId: op() });
    const after = rows<{ shop_id: string; n: number; s: string }>(await db.execute(sql`select shop_id, count(*)::int n, sum(effect_minor)::text s from ledger_transactions where shop_id = ${w.shopB} group by shop_id`));
    expect(after).toEqual(before);
    const bal = rows<{ id: string; balance_minor: number }>(await db.execute(sql`select id, balance_minor from customer_accounts where id in (${a.id}, ${b.id})`));
    expect(Object.fromEntries(bal.map((x) => [x.id, Number(x.balance_minor)]))).toEqual({ [a.id]: 10_000, [b.id]: 7_000 });
    // Using shop A's context on shop B's account is refused by the ledger service (not found).
    await expect(postCredit(db, w.ctxA, b.id, credit(100))).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Reconciliation across all accounts still matches.
    const owner = await actorFor(db, nextPhone());
    await grantAdmin(db, owner.userId);
    const rec = await runReconciliation(db, { ...owner, adminRole: "platform_owner" });
    expect(rec.mismatches).toEqual([]);
    expect(rec.accountsChecked).toBeGreaterThanOrEqual(2);
  });

  it("organization and regional totals equal the sum of shops and direct ledger SQL; concurrent shops stay correct", async () => {
    const w = await orgWorld(db);
    const ca = await customerIn(db, w.ctxA, { name: "A1" });
    const cb = await customerIn(db, w.ctxB, { name: "B1" });
    await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => postCredit(db, w.ctxA, ca.id, credit(1_000 + i))),
      ...Array.from({ length: 10 }, (_, i) => postCredit(db, w.ctxB, cb.id, credit(2_000 + i))),
    ]);
    await Promise.all([recordPayment(db, w.ctxA, ca.id, pay(500)), recordPayment(db, w.ctxB, cb.id, pay(700))]);
    // A reversed credit is excluded from "credit given" (same definition as the shop dashboard).
    const wrong = await postCredit(db, w.ctxA, ca.id, credit(4_000));
    await reverseTransaction(db, w.ctxA, wrong.transaction.id, { reason: "wrong_amount", operationId: op() });
    const r = await orgReport(db, w.org, { period: "today" });
    expect(r.shops.find((x) => x.shopId === w.shopA)!.reversals).toBe(1);
    const direct = rows<{ shop_id: string; credit: string; paid: string }>(
      await db.execute(sql`select t.shop_id, sum(t.amount_minor) filter (where t.type='credit')::text credit, sum(t.amount_minor) filter (where t.type='payment')::text paid
        from ledger_transactions t where t.shop_id in (${w.shopA}, ${w.shopB}) and not exists (select 1 from ledger_transactions x where x.reverses_transaction_id = t.id) group by t.shop_id`),
    );
    for (const d of direct) {
      const s = r.shops.find((x) => x.shopId === d.shop_id)!;
      expect([s.creditMinor, s.paymentsMinor]).toEqual([Number(d.credit), Number(d.paid)]);
    }
    expect(r.totals.creditMinor).toBe(r.shops.reduce((a, s) => a + s.creditMinor, 0));
    expect(r.totals.creditMinor).toBe(10_045 + 20_045);
    expect(r.totals.paymentsMinor).toBe(1_200);
    const [bal] = rows<{ s: string }>(await db.execute(sql`select sum(balance_minor)::text s from customer_accounts where shop_id in (${w.shopA}, ${w.shopB})`));
    expect(r.totals.outstandingMinor).toBe(Number(bal!.s));
    expect(r.regions.reduce((a, g) => a + g.creditMinor, 0)).toBe(r.totals.creditMinor);
    expect(r.regions.find((g) => g.regionId === w.north.id)!.creditMinor).toBe(10_045);
    // Regional manager North: exactly shop A's figures.
    const rm = await orgMember(db, w, "regional_manager", w.north.id);
    const { orgContext } = await import("@/server/org/scope");
    const rr = await orgReport(db, await orgContext(db, rm.actor, w.org.merchantId), { period: "today" });
    expect(rr.totals.creditMinor).toBe(10_045);
    // Ledger chain per account intact after concurrent posting.
    const seqs = rows<{ account_id: string; n: number; maxseq: number }>(await db.execute(sql`select account_id, count(*)::int n, max(account_seq)::int maxseq from ledger_transactions group by account_id`));
    for (const x of seqs) expect(x.n).toBe(x.maxseq);
  });
});

describe("offline multi-shop sync (§35–§39, §71, §83 scenarios 10–11)", () => {
  it("devices A, B (shop A) and C (shop B) offline → reconnect: no cross-shop replay, no duplicates, correct balances", async () => {
    const w = await orgWorld(db);
    const cA = await customerIn(db, w.ctxA, { name: "Shop A customer" });
    await postCredit(db, w.ctxA, cA.id, credit(20_000));
    const cB = await customerIn(db, w.ctxB, { name: "Shop B customer" });
    const staffA = await shopStaff(db, w, w.shopA);
    const staffB = await shopStaff(db, w, w.shopB);
    const devA = device(w.ctxA, serverTransport(() => w.ownerCookie), { deviceId: "deviceAAAA01" });
    const devB = device(staffA.ctx, serverTransport(() => staffA.cookie), { deviceId: "deviceBBBB01" });
    const devC = device(staffB.ctx, serverTransport(() => staffB.cookie), { deviceId: "deviceCCCC01" });
    // Owner's session is in shop A for device A.
    await db.execute(sql`update sessions set active_shop_id = ${w.shopA} where user_id = ${w.owner.userId}`);
    const o1 = creditOp(w.ctxA, cA.id, 5_000, { deviceId: "deviceAAAA01" });
    const o2 = paymentOp(staffA.ctx, cA.id, 8_000, { deviceId: "deviceBBBB01" });
    const o3 = creditOp(staffB.ctx, cB.id, 4_000, { deviceId: "deviceCCCC01" });
    await devA.add(o1);
    await devB.add(o2);
    await devC.add(o3);
    await Promise.all([devA.sync(), devB.sync(), devC.sync()]);
    // Replays (lost answers, double sends) change nothing.
    await Promise.all([devA.sync(), devB.sync(), devC.sync()]);
    for (const [d, id] of [[devA, o1.operationId], [devB, o2.operationId], [devC, o3.operationId]] as const) expect((await d.get(id)).state).toBe("synced");
    const byOp = rows<{ client_operation_id: string; shop_id: string; source: string }>(await db.execute(sql`select client_operation_id, shop_id, source from ledger_transactions where client_operation_id in (${o1.operationId}, ${o2.operationId}, ${o3.operationId})`));
    expect(byOp).toHaveLength(3);
    expect(Object.fromEntries(byOp.map((x) => [x.client_operation_id, x.shop_id]))).toEqual({ [o1.operationId]: w.shopA, [o2.operationId]: w.shopA, [o3.operationId]: w.shopB });
    const bal = rows<{ id: string; balance_minor: number }>(await db.execute(sql`select id, balance_minor from customer_accounts where id in (${cA.id}, ${cB.id})`));
    expect(Object.fromEntries(bal.map((x) => [x.id, Number(x.balance_minor)]))).toEqual({ [cA.id]: 17_000, [cB.id]: 4_000 });
  });

  it("stale shop context: a queue recorded in shop A is never applied while the session works in shop B (kept queued)", async () => {
    const w = await orgWorld(db);
    const cA = await customerIn(db, w.ctxA, { name: "A customer" });
    const devA = device(w.ctxA, serverTransport(() => w.ownerCookie), { deviceId: "deviceSTALE1" });
    const o = creditOp(w.ctxA, cA.id, 1_234, { deviceId: "deviceSTALE1" });
    await devA.add(o);
    // Meanwhile the owner switched to shop B (other tab / other device).
    await db.execute(sql`update sessions set active_shop_id = ${w.shopB} where user_id = ${w.owner.userId}`);
    const before = await moneyFingerprint(db);
    const report = await devA.sync();
    expect(report.reason).toBe("context");
    expect((await devA.get(o.operationId)).state).toBe("queued");
    const after = await moneyFingerprint(db);
    expect([after.b, after.l, after.n]).toEqual([before.b, before.l, before.n]);
    expect((await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, o.operationId))).length).toBe(0);
    // Back in shop A: the same operation applies exactly once, in shop A.
    await db.execute(sql`update sessions set active_shop_id = ${w.shopA} where user_id = ${w.owner.userId}`);
    await devA.sync();
    expect((await devA.get(o.operationId)).state).toBe("synced");
    const [row] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, o.operationId));
    expect(row!.shopId).toBe(w.shopA);
    // An older app without shopId: refused for a multi-shop person (never guessed), accepted for single-shop people.
    expect(toTransportResult({ ok: false, code: "FORBIDDEN", details: { reason: "shop_context" }, status: 403, network: false })).toEqual({ kind: "context" });
    const { syncOperations } = await import("@/server/domain/sync");
    await expect(syncOperations(db, w.ctxA, { protocol: 2, operations: [] } as never)).rejects.toMatchObject({ details: { reason: "shop_context" } });
    await expect(syncOperations(db, w.other.ctx, { protocol: 2, operations: [{ kind: "credit", accountId: (await customerIn(db, w.other.ctx)).id, body: credit(100) }] } as never)).resolves.toMatchObject({ results: [{ status: "applied" }] });
  });

  it("device moved / staff transferred: old shop's device revoked, its queue kept, new shop works; offboarding revokes sessions", async () => {
    const w = await orgWorld(db);
    const cA = await customerIn(db, w.ctxA, { name: "A customer" });
    const cB = await customerIn(db, w.ctxB, { name: "B customer" });
    const st = await shopStaff(db, w, w.shopA);
    const dev = device(st.ctx, serverTransport(() => st.cookie), { deviceId: "deviceMOVE01" });
    await dev.add(creditOp(st.ctx, cA.id, 1_000, { deviceId: "deviceMOVE01" }));
    await dev.sync();
    const pending = creditOp(st.ctx, cA.id, 2_000, { deviceId: "deviceMOVE01" });
    await dev.add(pending);
    const [member] = (await db.execute(sql`select id from staff_members where user_id = ${st.actor.userId} and shop_id = ${w.shopA}`) as unknown as { rows: { id: string }[] }).rows;
    await transferStaff(db, w.org, member!.id, w.shopB);
    const [d] = await db.select().from(syncDevices).where(eq(syncDevices.deviceId, "deviceMOVE01"));
    expect(d!.status).toBe("revoked");
    // The old queue is not replayed into shop B and not lost.
    const r = await dev.sync();
    expect(["context", "forbidden"]).toContain(r.reason);
    expect((await dev.get(pending.operationId)).state).not.toBe("synced");
    expect((await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, pending.operationId))).length).toBe(0);
    // The same phone now works for shop B with an explicitly authorized new scope.
    const ctxB = await asShop(db, st.actor, w.shopB);
    const devB = device(ctxB, serverTransport(() => st.cookie), { deviceId: "deviceMOVE01" });
    const ob = creditOp(ctxB, cB.id, 3_000, { deviceId: "deviceMOVE01" });
    await devB.add(ob);
    await devB.sync();
    expect((await devB.get(ob.operationId)).state).toBe("synced");
    // History preserved: the first credit is still authored by this person in shop A.
    const hist = rows<{ created_by: string; shop_id: string }>(await db.execute(sql`select created_by, shop_id from ledger_transactions where created_by = ${st.actor.userId} order by created_at`));
    expect(hist.map((x) => x.shop_id)).toEqual([w.shopA, w.shopB]);
    // Offboarding from the organization: sessions revoked, devices revoked.
    const res = await offboard(db, w.org, st.actor.userId, { scope: "organization" });
    expect(res.sessionsRevoked).toBeGreaterThan(0);
    const { GET: myShops } = await import("@/app/api/me/shops/route");
    const { call } = await import("../helpers");
    expect((await call(myShops as never, { method: "GET", cookie: st.cookie })).status).toBe(401);
    expect((await db.select().from(syncDevices).where(eq(syncDevices.userId, st.actor.userId))).every((x) => x.status === "revoked")).toBe(true);
    // A brand-new session works but has no shop left.
    const fresh = await sessionCookieFor(db, st.actor.userId);
    expect(((await call(myShops as never, { method: "GET", cookie: fresh })).json.data as { shops: unknown[] }).shops).toEqual([]);
  });
});
