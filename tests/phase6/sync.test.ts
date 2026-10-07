import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts, domainEvents, ledgerTransactions, notifications, sessions, staffMembers, syncDevices, syncOperations } from "@/server/db/schema";
import { POST as syncRoute } from "@/app/api/sync/route";
import { MemoryLock, MemoryStore } from "@/client/offline/engine";
import { BACKOFF_CAP_MS, MAX_SERVER_ATTEMPTS, backoffMs } from "@/client/offline/model";
import { getAccount, updateCreditLimit } from "@/server/domain/customers";
import { postCredit } from "@/server/domain/ledger";
import { dispatchDomainEvents } from "@/server/domain/notifications";
import { call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf, grantAdmin } from "../helpers";
import { credit, device, makeOp, payment, serverTransport, type Chaos } from "./kit";
import { SYNC_PROTOCOL } from "@/lib/sync-protocol";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

async function world(limit: number | null = 100_000) {
  const shop = await merchantWithShop(db, "Hanout Salam", limit);
  const c = await customerIn(db, shop.ctx, { name: "Ahmed Benali" });
  const cookie = await sessionCookieFor(db, shop.ctx.userId);
  return { ...shop, c, cookie };
}
const ledgerFor = (accountId: string) => db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, accountId));
const balance = async (ctx: Parameters<typeof getAccount>[1], id: string) => (await getAccount(db, ctx, id)).balanceMinor;

describe("queue → sync → server validation → ledger (§1, §10, §15)", () => {
  it("an offline credit is posted once through the ledger, as offline_sync, with the server's reference", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const o = credit(w.ctx, w.c.id, 20_000, { customerName: "Ahmed Benali" });
    await d.add(o);
    expect((await d.get(o.operationId)).state).toBe("queued");
    expect(await balance(w.ctx, w.c.id)).toBe(0); // nothing posted before the server says so

    const r = await d.sync();
    expect(r).toMatchObject({ status: "done", synced: 1, conflicts: 0, remaining: 0 });
    const after = await d.get(o.operationId);
    expect(after.state).toBe("synced");
    const rows = await ledgerFor(w.c.id);
    expect(rows).toHaveLength(1);
    expect([rows[0]!.source, rows[0]!.clientOperationId, rows[0]!.reference]).toEqual(["offline_sync", o.operationId, after.result!.reference]);
    expect(after.result!.balanceAfterMinor).toBe(20_000);
    const [rec] = await db.select().from(syncOperations).where(eq(syncOperations.operationId, o.operationId));
    expect([rec!.status, rec!.kind, rec!.receiveCount, rec!.protocolVersion]).toEqual(["applied", "credit", 1, SYNC_PROTOCOL]);
  });
});

describe("critical chaos (§19, §20, §59)", () => {
  it("server commits, the answer is lost, the client retries: ONE transaction", async () => {
    const w = await world();
    let chaos: Chaos = { dropAfter: true };
    const d = device(w.ctx, serverTransport(() => w.cookie, () => chaos));
    const o = credit(w.ctx, w.c.id, 15_000);
    await d.add(o);
    const first = await d.sync();
    expect(first).toMatchObject({ status: "stopped", reason: "timeout" });
    // Ambiguous outcome: still queued with the same key, never "failed", never a new id.
    const mid = await d.get(o.operationId);
    expect([mid.state, mid.attempts, mid.networkAttempts]).toEqual(["queued", 0, 1]);
    expect(await ledgerFor(w.c.id)).toHaveLength(1); // the server did commit

    chaos = {};
    await d.sync();
    expect((await d.get(o.operationId)).state).toBe("synced");
    expect(await ledgerFor(w.c.id)).toHaveLength(1);
    expect(await balance(w.ctx, w.c.id)).toBe(15_000);
    const [rec] = await db.select().from(syncOperations).where(eq(syncOperations.operationId, o.operationId));
    expect(rec!.receiveCount).toBe(2);
  });

  it("the server receives the same request twice at the same time: ONE transaction", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie, () => ({ duplicate: true })));
    const ops = [credit(w.ctx, w.c.id, 1_000), credit(w.ctx, w.c.id, 2_000), payment(w.ctx, w.c.id, 500)];
    await d.add(...ops);
    await d.sync();
    expect(await ledgerFor(w.c.id)).toHaveLength(3);
    expect(await balance(w.ctx, w.c.id)).toBe(2_500);
  });

  it("the device goes offline after saving: the operation stays queued, nothing is posted", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie, () => ({ dropBefore: true })));
    const o = credit(w.ctx, w.c.id, 3_000);
    await d.add(o);
    for (let i = 0; i < 10; i++) await d.sync();
    const after = await d.get(o.operationId);
    expect([after.state, after.attempts]).toEqual(["queued", 0]); // offline never burns the retry budget
    expect(after.networkAttempts).toBe(10);
    expect(await ledgerFor(w.c.id)).toHaveLength(0);
  });

  it("the app crashes during synchronization: the operation is recoverable and posted once", async () => {
    const w = await world();
    const store = new MemoryStore();
    // Run 1 dies after the request reached the server: the store says "syncing" forever.
    const crashing = device(w.ctx, {
      async send(body) {
        await serverTransport(() => w.cookie).send(body);
        throw new Error("tab killed");
      },
    }, { store });
    const o = credit(w.ctx, w.c.id, 4_000);
    await crashing.add(o);
    await expect(crashing.sync()).rejects.toThrow("tab killed");
    expect((await crashing.get(o.operationId)).state).toBe("syncing");
    // Reopen (new lock, same persisted store): recovered and confirmed, still one posting.
    const reopened = device(w.ctx, serverTransport(() => w.cookie), { store });
    await reopened.sync();
    expect((await reopened.get(o.operationId)).state).toBe("synced");
    expect(await ledgerFor(w.c.id)).toHaveLength(1);
  });

  it("network changes on and off repeatedly: stable, no duplicate, nothing lost (§45)", async () => {
    const w = await world();
    let n = 0;
    const d = device(w.ctx, serverTransport(() => w.cookie, () => (n++ % 3 === 0 ? { dropBefore: true } : n % 3 === 1 ? { dropAfter: true } : {})));
    const ops = Array.from({ length: 30 }, (_, i) => (i % 4 === 3 ? payment(w.ctx, w.c.id, 100) : credit(w.ctx, w.c.id, 1_000)));
    await d.add(...ops);
    for (let i = 0; i < 40 && (await d.ops()).some((o) => o.state !== "synced"); i++) await d.sync({ batchSize: 5 });
    expect((await d.ops()).every((o) => o.state === "synced")).toBe(true);
    expect(await ledgerFor(w.c.id)).toHaveLength(30);
    expect(await balance(w.ctx, w.c.id)).toBe(23 * 1_000 - 7 * 100);
  });
});

describe("one sync runner (§46)", () => {
  it("two tabs sharing the device lock: the second run is refused while the first sends", async () => {
    const w = await world();
    const store = new MemoryStore();
    const lock = new MemoryLock();
    const tabA = device(w.ctx, serverTransport(() => w.cookie), { store, lock });
    const tabB = device(w.ctx, serverTransport(() => w.cookie), { store, lock });
    await tabA.add(credit(w.ctx, w.c.id, 1_000), credit(w.ctx, w.c.id, 2_000));
    const [a, b] = await Promise.all([tabA.sync(), tabB.sync()]);
    expect([a.status, b.status].sort()).toEqual(["busy", "done"]);
    expect(await ledgerFor(w.c.id)).toHaveLength(2);
  });

  it("even without a lock (two workers, two windows), the server keeps it to one posting per operation", async () => {
    const w = await world();
    const store = new MemoryStore();
    const workers = [0, 1, 2].map(() => device(w.ctx, serverTransport(() => w.cookie), { store, lock: new MemoryLock() }));
    const ops = Array.from({ length: 8 }, () => credit(w.ctx, w.c.id, 1_000));
    await workers[0]!.add(...ops);
    await Promise.all(workers.map((x) => x.sync()));
    await workers[0]!.sync();
    expect(await ledgerFor(w.c.id)).toHaveLength(8);
    expect(await balance(w.ctx, w.c.id)).toBe(8_000);
  });
});

describe("offline customers and dependencies (§12, §13, §16, §24)", () => {
  it("customer + credit + payment recorded offline: created once, then posted in order to the new account", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const create = makeOp(w.ctx, "createCustomer", { body: { name: "Youssef Alami", phone: nextPhone(), notify: false, language: "ar" } });
    const cr = makeOp(w.ctx, "credit", { dependsOn: create.operationId, body: { amountMinor: 30_000, notify: false } });
    const pay = makeOp(w.ctx, "payment", { dependsOn: create.operationId, body: { amountMinor: 10_000, method: "cash", notify: false } });
    // Stored out of order on purpose: the engine sends the creation first.
    await d.add(pay, cr, create);
    await d.sync();
    const [c1, c2, c3] = [await d.get(create.operationId), await d.get(cr.operationId), await d.get(pay.operationId)];
    expect([c1.state, c2.state, c3.state]).toEqual(["synced", "synced", "synced"]);
    const accountId = c1.result!.accountId!;
    expect([c2.accountId, c3.accountId]).toEqual([accountId, accountId]);
    expect(await balance(w.ctx, accountId)).toBe(20_000);

    // A retry of the creation (answer lost) returns the same customer, never a second one.
    const again = await call(syncRoute, { cookie: w.cookie, body: { protocol: 2, operations: [{ kind: "createCustomer", body: create.body }] } });
    const res = (again.json.data as { results: { status: string; ref: { accountId: string } }[] }).results[0]!;
    expect([res.status, res.ref.accountId]).toEqual(["replayed", accountId]);
    const accounts = await db.select().from(customerAccounts).where(eq(customerAccounts.shopId, w.ctx.shop.id));
    expect(accounts.filter((a) => a.displayName === "Youssef Alami")).toHaveLength(1);
  });

  it("phone already in the carnet: conflict with the existing customer; the merchant uses it and the credit follows", async () => {
    const w = await world();
    const phone = nextPhone();
    const existing = await customerIn(db, w.ctx, { name: "Ahmed Benali", phone });
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const create = makeOp(w.ctx, "createCustomer", { body: { name: "Ahmed Benali", phone, notify: false } });
    const cr = makeOp(w.ctx, "credit", { dependsOn: create.operationId, body: { amountMinor: 5_000, notify: false } });
    await d.add(create, cr);
    await d.sync();
    const c1 = await d.get(create.operationId);
    expect([c1.state, c1.error?.code, (c1.error?.details?.existing as { id: string }).id]).toEqual(["conflict", "DUPLICATE_CUSTOMER", existing.id]);
    // The dependent credit waits for the decision: not refused, not posted anywhere.
    expect((await d.get(cr.operationId)).state).toBe("queued");
    expect(await ledgerFor(existing.id)).toHaveLength(0);
    // "Use this customer" (what SyncProvider.useExistingCustomer stores).
    await d.add({ ...c1, state: "cancelled", resolvedWith: { accountId: existing.id } }, { ...(await d.get(cr.operationId)), accountId: existing.id });
    await d.sync();
    expect((await d.get(cr.operationId)).state).toBe("synced");
    expect(await balance(w.ctx, existing.id)).toBe(5_000);
    expect((await db.select().from(customerAccounts).where(eq(customerAccounts.shopId, w.ctx.shop.id))).length).toBe(2);
  });

  it("similar name: conflict; 'create anyway' is a new decision and is accepted", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const create = makeOp(w.ctx, "createCustomer", { body: { name: "Ahmed Benaly", phone: nextPhone(), notify: false } });
    await d.add(create);
    await d.sync();
    const c1 = await d.get(create.operationId);
    expect([c1.state, c1.error?.code]).toEqual(["conflict", "SIMILAR_CUSTOMER"]);
    await d.add({ ...c1, state: "queued", error: undefined, body: { ...c1.body, allowSimilar: true } });
    await d.sync();
    expect((await d.get(create.operationId)).state).toBe("synced");
  });

  it("a cancelled offline customer turns its waiting credit into a visible conflict, never a silent drop", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const create = makeOp(w.ctx, "createCustomer", { body: { name: "Salma", phone: nextPhone(), notify: false } });
    const cr = makeOp(w.ctx, "credit", { dependsOn: create.operationId, body: { amountMinor: 5_000 } });
    await d.add({ ...create, state: "cancelled" }, cr);
    await d.sync();
    const after = await d.get(cr.operationId);
    expect([after.state, after.error?.code]).toEqual(["conflict", "DEPENDENCY_CANCELLED"]);
  });
});

describe("financial conflicts: the server ledger decides (§21–23)", () => {
  it("offline device saw 500, another device made it 700, offline +200 → 900 through the ledger (never 500+200 written over)", async () => {
    const w = await world(null);
    await postCredit(db, w.ctx, w.c.id, { amountMinor: 50_000, operationId: op(), overrideLimit: false, notify: false });
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const o = credit(w.ctx, w.c.id, 20_000);
    o.display.lastKnownBalanceMinor = 50_000;
    await d.add(o);
    await postCredit(db, w.ctx, w.c.id, { amountMinor: 20_000, operationId: op(), overrideLimit: false, notify: false }); // other device
    await d.sync();
    expect(await balance(w.ctx, w.c.id)).toBe(90_000);
    expect((await d.get(o.operationId)).result!.balanceAfterMinor).toBe(90_000);
  });

  it("limit lowered while offline (1 000 → 500), offline credit 600 → CONFLICT, balance untouched, owner override never replayed", async () => {
    const w = await world(100_000);
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const o = makeOp(w.ctx, "credit", { accountId: w.c.id, body: { amountMinor: 60_000, overrideLimit: true, overrideReason: "trusted customer" } });
    await d.add(o);
    await updateCreditLimit(db, w.ctx, w.c.id, 50_000);
    await d.sync();
    const after = await d.get(o.operationId);
    expect([after.state, after.error?.code]).toEqual(["conflict", "CREDIT_LIMIT_EXCEEDED"]);
    expect(await ledgerFor(w.c.id)).toHaveLength(0);
  });

  it("a key reused with another amount is refused; nothing is posted twice", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const o = credit(w.ctx, w.c.id, 1_000);
    await d.add(o);
    await d.sync();
    const forged = { ...credit(w.ctx, w.c.id, 9_000), operationId: o.operationId, body: { ...o.body, amountMinor: 9_000 } };
    await d.add(forged);
    await d.sync();
    const after = await d.get(o.operationId);
    expect([after.state, after.error?.code]).toEqual(["conflict", "IDEMPOTENCY_MISMATCH"]);
    expect(await ledgerFor(w.c.id)).toHaveLength(1);
    const [rec] = await db.select().from(syncOperations).where(eq(syncOperations.operationId, o.operationId));
    expect(rec!.mismatchCount).toBe(1);
  });

  it("reversal queued offline: applied once; already reversed by another device → conflict", async () => {
    const w = await world();
    const t = await postCredit(db, w.ctx, w.c.id, { amountMinor: 7_000, operationId: op(), overrideLimit: false, notify: false });
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const rev = makeOp(w.ctx, "reversal", { transactionId: t.transaction.id, body: { reason: "wrong_amount" } });
    await d.add(rev);
    await d.sync();
    expect((await d.get(rev.operationId)).state).toBe("synced");
    expect(await balance(w.ctx, w.c.id)).toBe(0);
    const rev2 = makeOp(w.ctx, "reversal", { transactionId: t.transaction.id, body: { reason: "duplicate" } });
    await d.add(rev2);
    await d.sync();
    expect((await d.get(rev2.operationId)).error?.code).toBe("ALREADY_REVERSED");
  });

  it("another shop's customer id from a device is refused and nothing is posted (tenancy)", async () => {
    const w = await world();
    const other = await merchantWithShop(db, "Other");
    const theirs = await customerIn(db, other.ctx);
    const d = device(w.ctx, serverTransport(() => w.cookie));
    const o = credit(w.ctx, theirs.id, 1_000);
    await d.add(o);
    await d.sync();
    expect((await d.get(o.operationId)).error?.code).toBe("NOT_FOUND");
    expect(await ledgerFor(theirs.id)).toHaveLength(0);
  });
});

describe("authorization and session at sync time (§37, §38, §59)", () => {
  it("staff disabled while offline: their queued credit is refused, kept, nothing posted", async () => {
    const w = await world();
    const staff = await staffOf(db, w.ctx);
    const cookie = await sessionCookieFor(db, staff.userId);
    const d = device(staff, serverTransport(() => cookie));
    const o = credit(staff, w.c.id, 2_000);
    await d.add(o);
    await db.update(staffMembers).set({ status: "suspended" }).where(eq(staffMembers.userId, staff.userId));
    const r = await d.sync();
    expect(r.reason).toBe("forbidden");
    const after = await d.get(o.operationId);
    expect(after.state).toBe("conflict");
    expect(await ledgerFor(w.c.id)).toHaveLength(0);
  });

  it("session expired while offline: sending pauses, nothing lost; after signing in again the same operation posts once", async () => {
    const w = await world();
    let cookie = w.cookie;
    const d = device(w.ctx, serverTransport(() => cookie));
    const o = credit(w.ctx, w.c.id, 2_500);
    await d.add(o);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(sessions.userId, w.ctx.userId));
    const r = await d.sync();
    expect(r).toMatchObject({ status: "stopped", reason: "auth" });
    expect((await d.get(o.operationId)).state).toBe("queued");
    cookie = await sessionCookieFor(db, w.ctx.userId);
    await d.sync();
    expect((await d.get(o.operationId)).state).toBe("synced");
    expect(await ledgerFor(w.c.id)).toHaveLength(1);
  });
});

describe("retries, versions and protocol rules (§18, §52, §60)", () => {
  it("server errors: bounded retries with growing jittered backoff, then FAILED — kept, never deleted", async () => {
    const w = await world();
    let now = 1_000_000;
    const d = device(w.ctx, { send: async () => ({ kind: "server", code: "INTERNAL" }) });
    const o = credit(w.ctx, w.c.id, 1_000);
    await d.add(o);
    const delays: number[] = [];
    for (let i = 0; i < MAX_SERVER_ATTEMPTS + 2; i++) {
      await d.sync({ ignoreBackoff: false, now: () => now });
      const cur = await d.get(o.operationId);
      if (cur.nextAttemptAt) {
        delays.push(cur.nextAttemptAt - now);
        now = cur.nextAttemptAt;
      }
    }
    const after = await d.get(o.operationId);
    expect([after.state, after.attempts]).toEqual(["failed", MAX_SERVER_ATTEMPTS]);
    expect(delays).toHaveLength(MAX_SERVER_ATTEMPTS - 1);
    for (let i = 1; i < delays.length; i++) expect(delays[i]!).toBeGreaterThan(delays[i - 1]! / 2); // grows (with jitter)
    for (let a = 1; a < 20; a++) {
      expect(backoffMs(a, () => 0)).toBeLessThanOrEqual(BACKOFF_CAP_MS);
      expect(backoffMs(a, () => 1)).toBeLessThanOrEqual(BACKOFF_CAP_MS);
    }
  });

  it("a device with an unsupported sync protocol is refused before anything is applied; its queue is kept", async () => {
    const w = await world();
    const d = device(w.ctx, serverTransport(() => w.cookie, () => ({ protocol: 99 })));
    const o = credit(w.ctx, w.c.id, 1_000);
    await d.add(o);
    const r = await d.sync();
    expect(r).toMatchObject({ status: "stopped", reason: "version" });
    expect((await d.get(o.operationId)).state).toBe("queued");
    expect(await ledgerFor(w.c.id)).toHaveLength(0);
  });

  it("no operation without an idempotency key; no digital payment through the offline queue; protocol 1 devices still work", async () => {
    const w = await world();
    const noKey = await call(syncRoute, { cookie: w.cookie, body: { protocol: 2, operations: [{ kind: "credit", accountId: w.c.id, body: { amountMinor: 100 } }] } });
    expect(noKey.json.error?.code).toBe("VALIDATION");
    const card = await call(syncRoute, { cookie: w.cookie, body: { protocol: 2, operations: [{ kind: "payment", accountId: w.c.id, body: { amountMinor: 100, method: "card", operationId: op() } }] } });
    expect(card.json.error?.code).toBe("VALIDATION");
    const digital = await call(syncRoute, { cookie: w.cookie, body: { protocol: 2, operations: [{ kind: "digitalPayment", body: { amountMinor: 100, operationId: op() } }] } });
    expect(digital.json.error?.code).toBe("VALIDATION");
    const v1customer = await call(syncRoute, { cookie: w.cookie, body: { operations: [{ kind: "createCustomer", body: { name: "Nadia", phone: nextPhone(), operationId: op() } }] } });
    expect(v1customer.json.error?.code).toBe("VALIDATION"); // needs protocol 2
    const v1 = await call(syncRoute, { cookie: w.cookie, body: { operations: [{ kind: "credit", accountId: w.c.id, body: { amountMinor: 100, operationId: op() } }] } });
    expect((v1.json.data as { results: { status: string }[] }).results[0]!.status).toBe("applied");
    expect(await ledgerFor(w.c.id)).toHaveLength(1);
  });
});

describe("multi-device (§36) and notifications (§55)", () => {
  it("device A credits +200, device B collects -100: both posted through the ledger, both devices known", async () => {
    const w = await world();
    const staff = await staffOf(db, w.ctx);
    const staffCookie = await sessionCookieFor(db, staff.userId);
    await postCredit(db, w.ctx, w.c.id, { amountMinor: 10_000, operationId: op(), overrideLimit: false, notify: false });
    const a = device(w.ctx, serverTransport(() => w.cookie), { deviceId: "deviceAAAA01" });
    const b = device(staff, serverTransport(() => staffCookie), { deviceId: "deviceBBBB02" });
    await a.add(makeOp(w.ctx, "credit", { accountId: w.c.id, body: { amountMinor: 20_000 }, deviceId: "deviceAAAA01" }));
    await b.add(makeOp(staff, "payment", { accountId: w.c.id, body: { amountMinor: 10_000, method: "cash" }, deviceId: "deviceBBBB02" }));
    await Promise.all([a.sync(), b.sync()]);
    expect(await balance(w.ctx, w.c.id)).toBe(20_000);
    const devices = await db.select().from(syncDevices).where(eq(syncDevices.shopId, w.ctx.shop.id));
    expect(devices.map((x) => x.deviceId).sort()).toEqual(["deviceAAAA01", "deviceBBBB02"]);
    expect(devices.every((x) => x.queueSize >= 0 && x.lastSyncAt)).toBe(true);
  });

  it("no customer message for an unconfirmed offline credit; exactly one after the server posts it", async () => {
    const w = await world();
    await dispatchDomainEvents(db);
    const before = await db.select().from(notifications).where(eq(notifications.template, "credit"));
    const d = device(w.ctx, serverTransport(() => w.cookie, () => ({ dropBefore: true })));
    const o = credit(w.ctx, w.c.id, 1_200);
    await d.add(o);
    await d.sync();
    await dispatchDomainEvents(db);
    expect(await db.select().from(notifications).where(eq(notifications.template, "credit"))).toHaveLength(before.length);
    const online = device(w.ctx, serverTransport(() => w.cookie), { store: d.store });
    await online.sync();
    await online.sync();
    await dispatchDomainEvents(db);
    const events = await db.select().from(domainEvents).where(and(eq(domainEvents.type, "CreditPosted"), eq(domainEvents.shopId, w.ctx.shop.id)));
    expect(events).toHaveLength(1);
    expect(await db.select().from(notifications).where(eq(notifications.template, "credit"))).toHaveLength(before.length + 1);
  });
});

describe("observability and admin diagnostics (§49–51)", () => {
  it("admin only; metrics count retries and refusals; alerts fire for reused keys, outdated devices and large/old queues", async () => {
    const { GET: adminSync } = await import("@/app/api/admin/sync/route");
    const { GET: adminDevices } = await import("@/app/api/admin/sync/devices/route");
    const { GET: adminMetrics } = await import("@/app/api/admin/metrics/route");
    const w = await world();
    let chaos: Chaos = { dropAfter: true };
    const d = device(w.ctx, serverTransport(() => w.cookie, () => chaos), { deviceId: "deviceOBS001" });
    const o = credit(w.ctx, w.c.id, 1_000);
    await d.add(o);
    await d.sync();
    chaos = {};
    await d.sync();
    await d.add({ ...o, state: "queued", body: { ...o.body, amountMinor: 5_000 } }); // reused key
    await d.sync();
    chaos = { protocol: 99 };
    await d.add(credit(w.ctx, w.c.id, 1_000));
    await d.sync();
    await db.update(syncDevices).set({ queueSize: 500, oldestPendingAt: new Date(Date.now() - 48 * 3_600_000) }).where(eq(syncDevices.deviceId, "deviceOBS001"));

    for (const h of [adminSync, adminDevices, adminMetrics]) expect((await call(h, { method: "GET", cookie: w.cookie })).status).toBe(403);
    await grantAdmin(db, w.ctx.userId);
    const ops = ((await call(adminSync, { method: "GET", cookie: w.cookie, path: `/api/admin/sync?operationId=${o.operationId}` })).json.data as { items: { receiveCount: number; mismatchCount: number }[] }).items;
    expect([ops[0]!.receiveCount, ops[0]!.mismatchCount]).toEqual([2, 1]);
    const devs = (await call(adminDevices, { method: "GET", cookie: w.cookie, path: "/api/admin/sync/devices?deviceId=deviceOBS001" })).json.data as { protocolVersion: number }[];
    expect(devs[0]!.protocolVersion).toBe(99);
    const m = (await call(adminMetrics, { method: "GET", cookie: w.cookie })).json.data as { metrics: { sync: Record<string, number> }; alerts: { id: string }[] };
    expect(m.metrics.sync.retriedOperations).toBeGreaterThanOrEqual(1);
    expect(m.metrics.sync.idempotencyMismatches).toBe(1);
    expect(m.alerts.map((a) => a.id)).toEqual(expect.arrayContaining(["sync_idempotency_conflicts", "sync_large_queue", "sync_oldest_pending", "sync_version_mismatch"]));
  });
});
