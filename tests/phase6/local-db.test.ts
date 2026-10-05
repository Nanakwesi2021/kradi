import { describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { DB_NAME, DeviceLock, LocalDb, openDb } from "@/client/offline/idb";
import { LEGACY_OWNER, newSyncOpDefaults, PRIORITY, SYNCED_RETENTION_MS, type SyncOp } from "@/client/offline/model";
import { LOCAL_SCHEMA_VERSION } from "@/lib/sync-protocol";

const A = "userA:shop1";
const B = "userB:shop1";
function op(owner: string, extra: Partial<SyncOp> = {}): Omit<SyncOp, "seq" | "displayId"> {
  const id = crypto.randomUUID();
  return {
    ...newSyncOpDefaults,
    operationId: id,
    owner,
    deviceId: "dev12345",
    kind: "credit",
    priority: PRIORITY.credit,
    accountId: crypto.randomUUID(),
    body: { operationId: id, amountMinor: 1_000 },
    display: { customerName: "Ahmed" },
    createdAt: new Date().toISOString(),
    ...extra,
  };
}

/** Writes a v1 database exactly as the Phase 2–5 client did. */
async function seedV1(factory: IDBFactory, rows: Record<string, unknown>[]) {
  const db = await openDb(factory, 1);
  const tx = db.transaction("pending_operations", "readwrite");
  for (const r of rows) tx.objectStore("pending_operations").put(r);
  await new Promise((res) => (tx.oncomplete = res));
  db.close();
}

describe("local schema migration v1 → v2 (§34, §53)", () => {
  it("keeps every v1 operation (ids, amounts, results), never sends an unowned one silently, removes the old store only after copying", async () => {
    const factory = new IDBFactory();
    const v1 = [
      { operationId: crypto.randomUUID(), kind: "credit", accountId: crypto.randomUUID(), body: { operationId: "x", amountMinor: 2_000, deviceId: "abcdef1234" }, display: { customerName: "Hassan" }, createdAt: "2026-09-01T10:00:00.000Z", status: "pending", attempts: 2 },
      { operationId: crypto.randomUUID(), kind: "payment", accountId: crypto.randomUUID(), body: { operationId: "y", amountMinor: 500 }, createdAt: "2026-09-01T11:00:00.000Z", status: "rejected", error: { code: "CREDIT_LIMIT_EXCEEDED" } },
      { operationId: crypto.randomUUID(), kind: "credit", accountId: crypto.randomUUID(), body: { operationId: "z", amountMinor: 700 }, createdAt: "2026-09-01T12:00:00.000Z", status: "synced", result: { reference: "K-ABCDEFGH" } },
    ];
    await seedV1(factory, v1);
    const local = await LocalDb.open(factory);
    expect(local.db.version).toBe(LOCAL_SCHEMA_VERSION);
    expect([...local.db.objectStoreNames]).not.toContain("pending_operations");
    const rows = await local.list(LEGACY_OWNER);
    expect(rows.map((r) => r.operationId)).toEqual(v1.map((r) => r.operationId));
    expect(rows.map((r) => r.body.amountMinor)).toEqual([2_000, 500, 700]);
    expect(rows.map((r) => r.state)).toEqual(["conflict", "conflict", "synced"]);
    expect(rows[0]!.error?.code).toBe("UNCONFIRMED_OWNER");
    expect(rows[2]!.result?.reference).toBe("K-ABCDEFGH");
    expect(rows[0]!.displayId).toBe("OP-ABCDEF-000001");
    // The counter continues after the migrated records.
    const next = await local.add(op(A));
    expect(next.seq).toBe(4);
    local.close();
  });

  it("a fresh install creates v2 directly; reopening an up-to-date database changes nothing", async () => {
    const factory = new IDBFactory();
    const l1 = await LocalDb.open(factory);
    const saved = await l1.add(op(A));
    l1.close();
    const l2 = await LocalDb.open(factory);
    expect((await l2.list(A)).map((o) => o.operationId)).toEqual([saved.operationId]);
    l2.close();
    expect((await factory.databases()).find((d) => d.name === DB_NAME)?.version).toBe(LOCAL_SCHEMA_VERSION);
  });
});

describe("persistence across refresh, app close and restart (§41–43)", () => {
  it("an operation saved before closing is there, unchanged, after reopening (same browser storage)", async () => {
    const factory = new IDBFactory();
    const before = await LocalDb.open(factory);
    const saved = await before.add(op(A, { display: { customerName: "Fatima", lastKnownBalanceMinor: 5_000 } }));
    before.close(); // tab closed / page refreshed / device restarted: only IndexedDB survives
    const after = await LocalDb.open(factory);
    const [o] = await after.list(A);
    expect(o).toEqual(saved);
    expect(o!.state).toBe("queued");
    after.close();
  });

  it("concurrent saves get distinct, ordered sequence numbers (two tabs recording at once)", async () => {
    const factory = new IDBFactory();
    const t1 = await LocalDb.open(factory);
    const t2 = await LocalDb.open(factory);
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? t1 : t2).add(op(A))));
    expect(new Set(made.map((m) => m.seq)).size).toBe(20);
    expect(new Set(made.map((m) => m.displayId)).size).toBe(20);
    t1.close();
    t2.close();
  });
});

describe("retention never deletes unsynchronized work (§60)", () => {
  it("purge removes only old synced/cancelled records", async () => {
    const factory = new IDBFactory();
    const l = await LocalDb.open(factory);
    const old = new Date(Date.now() - SYNCED_RETENTION_MS * 30).toISOString();
    const states: SyncOp["state"][] = ["queued", "syncing", "failed", "conflict", "synced", "cancelled"];
    for (const s of states) await l.add(op(A, { state: s, createdAt: old, lastAttemptAt: old, syncedAt: s === "synced" ? old : undefined }));
    expect(await l.purge(A)).toBe(2);
    expect((await l.list(A)).map((o) => o.state).sort()).toEqual(["conflict", "failed", "queued", "syncing"]);
    l.close();
  });
});

describe("shared phone: owner isolation and logout (§39–40)", () => {
  it("user B never lists user A's operations; logout wipes A's read cache and analytics but keeps A's operations", async () => {
    const factory = new IDBFactory();
    const l = await LocalDb.open(factory);
    await l.add(op(A));
    await l.cacheCustomers(A, [{ id: "c1", name: "Ahmed", nameSearch: "ahmed", balanceMinor: 1_000, creditLimitMinor: null, label: "up_to_date" }]);
    await l.addEvent(A, "flow_completed", { flow: "credit" });
    await l.setCurrentOwner(A);
    expect(await l.list(B)).toEqual([]);
    expect(await l.cachedCustomers(B)).toEqual([]);

    await l.clearCache(A); // MerchantLogout → prepareLogout
    await l.setCurrentOwner(null);
    expect(await l.cachedCustomers(A)).toEqual([]);
    expect(await l.takeEvents(A)).toEqual([]);
    expect(await l.list(A)).toHaveLength(1); // unsent money is never deleted by a logout
    expect(await l.currentOwner()).toBeNull();
    l.close();
  });

  it("nothing secret is stored: no session token, OTP or password fields in any store", async () => {
    const factory = new IDBFactory();
    const l = await LocalDb.open(factory);
    await l.add(op(A));
    await l.deviceId();
    await l.setSessionVerifiedAt(A, Date.now());
    const dump: unknown[] = [];
    for (const name of l.db.objectStoreNames) {
      const tx = l.db.transaction(name, "readonly");
      dump.push(await new Promise((res) => (tx.objectStore(name).getAll().onsuccess = (e) => res((e.target as IDBRequest).result))));
    }
    expect(JSON.stringify(dump)).not.toMatch(/token|otp|password|secret|kredi_session/i);
    l.close();
  });

  it("cached balances are replaced by the server's after a posting, or dropped (§32)", async () => {
    const factory = new IDBFactory();
    const l = await LocalDb.open(factory);
    await l.cacheCustomers(A, [
      { id: "c1", name: "Ahmed", nameSearch: "ahmed", balanceMinor: 1_000, creditLimitMinor: null, label: "up_to_date" },
      { id: "c2", name: "Sara", nameSearch: "sara", balanceMinor: 2_000, creditLimitMinor: null, label: "up_to_date" },
    ]);
    await l.updateCachedBalance(A, "c1", 4_000);
    await l.updateCachedBalance(A, "c2", undefined);
    const rows = await l.cachedCustomers(A);
    expect(rows.map((r) => [r.id, r.balanceMinor])).toEqual([["c1", 4_000]]);
    // Snapshots older than the maximum age are never shown.
    expect(await l.cachedCustomers(A, Date.now() + 8 * 24 * 3_600_000)).toEqual([]);
    l.close();
  });

  it("the analytics queue is bounded and separate from operations (§48)", async () => {
    const factory = new IDBFactory();
    const l = await LocalDb.open(factory);
    await l.add(op(A));
    for (let i = 0; i < LocalDb.ANALYTICS_CAP + 30; i++) await l.addEvent(A, "flow_completed");
    const tx = l.db.transaction("analytics", "readonly");
    const count = await new Promise<number>((res) => (tx.objectStore("analytics").count().onsuccess = (e) => res((e.target as IDBRequest<number>).result)));
    expect(count).toBe(LocalDb.ANALYTICS_CAP);
    expect(await l.list(A)).toHaveLength(1);
    l.close();
  });
});

describe("cross-tab lock without the Web Locks API (§46)", () => {
  it("only one holder at a time; an expired lease (dead tab) can be taken over", async () => {
    const factory = new IDBFactory();
    const l = await LocalDb.open(factory);
    const tab1 = new DeviceLock(l, A, "tab1", 30_000, undefined);
    const tab2 = new DeviceLock(l, A, "tab2", 30_000, undefined);
    let inside = 0;
    let max = 0;
    const work = async () => {
      inside += 1;
      max = Math.max(max, inside);
      await new Promise((r) => setTimeout(r, 30));
      inside -= 1;
      return "ran";
    };
    const results = await Promise.all([tab1.run(work), tab2.run(work), tab1.run(work)]);
    expect(max).toBe(1);
    expect(results.filter((r) => r === "ran").length).toBeGreaterThanOrEqual(1);
    expect(results).toContain("busy");
    // A tab that died while holding the lease: after expiry another tab proceeds.
    // One fixed clock: the result must not depend on how fast the machine is.
    const t0 = Date.now() + 1_000;
    expect(await l.tryLease(A, "ghost", 10, t0)).toBe(true);
    expect(await l.tryLease(A, "tab2", 10, t0 + 1)).toBe(false);
    expect(await l.tryLease(A, "tab2", 10, t0 + 50)).toBe(true);
    l.close();
  });
});
