import { LOCAL_SCHEMA_VERSION } from "@/lib/sync-protocol";
import type { OpStore, SyncLock } from "./engine";
import { CANCELLED_RETENTION_MS, displayIdFor, LEGACY_OWNER, PRIORITY, SYNCED_RETENTION_MS, type OpKind, type SyncOp } from "./model";

/**
 * Local database (Phase 6 §6–7, §34, §53). IndexedDB, never localStorage,
 * for anything financial. One database, versioned; every version upgrade is
 * a single versionchange transaction, so a failed upgrade leaves the previous
 * version intact and an app update can never drop queued operations.
 *
 * Stores (v2)
 *   operations  pending/synced operations (the only financial data here), by owner
 *   device      device identity, operation counter, lock leases, session check time
 *   cache       read-only snapshots for offline display (customers), by owner, with fetch time
 *   analytics   product events waiting for the network, separate from operations
 *
 * Deliberately not stored: session tokens (HttpOnly cookie only), OTP codes,
 * passwords, payment credentials, full ledgers, customer phone numbers
 * beyond the last digits needed to tell two people apart.
 *
 * History
 *   v1 (Phase 2–5): store `pending_operations`, no owner, states queued…conflict.
 *   v2 (Phase 6):   records moved to `operations` under owner "legacy", held for
 *                   the next signed-in merchant to confirm (never sent silently).
 */

export const DB_NAME = "kredi";
const OPS = "operations";
const DEVICE = "device";
const CACHE = "cache";
const ANALYTICS = "analytics";
const V1_STORE = "pending_operations";

type V1Op = {
  operationId: string;
  kind: "credit" | "payment" | "cashSale";
  accountId?: string;
  body: { operationId: string; amountMinor: number; deviceId?: string; clientRecordedAt?: string } & Record<string, unknown>;
  display?: { customerName?: string; lastKnownBalanceMinor?: number };
  createdAt: string;
  status: string;
  attempts?: number;
  lastAttemptAt?: string;
  error?: SyncOp["error"];
  result?: SyncOp["result"];
};

/** v1 → v2 record. Exported for the migration tests. */
export function migrateV1(o: V1Op, seq: number): SyncOp {
  const deviceId = o.body.deviceId ?? "legacy00";
  const synced = o.status === "synced";
  return {
    operationId: o.operationId,
    displayId: displayIdFor(deviceId, seq),
    seq,
    owner: LEGACY_OWNER,
    deviceId,
    kind: o.kind as OpKind,
    priority: PRIORITY[o.kind],
    accountId: o.accountId,
    body: o.body,
    display: { ...o.display, amountMinor: o.body.amountMinor },
    createdAt: o.createdAt,
    // v1 did not record who made the operation: never sent until a signed-in
    // merchant of this device confirms it is theirs (Phase 6 §40).
    state: synced ? "synced" : "conflict",
    attempts: o.attempts ?? 0,
    networkAttempts: 0,
    lastAttemptAt: o.lastAttemptAt,
    error: synced ? undefined : { code: "UNCONFIRMED_OWNER", details: o.error ? { previous: o.error.code } : undefined },
    result: o.result,
    protocol: 1,
  };
}

export function openDb(factory: IDBFactory = indexedDB, version = LOCAL_SCHEMA_VERSION): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, version);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      const tx = req.transaction!;
      const from = ev.oldVersion;
      if (from < 2 && version >= 2) {
        const ops = db.createObjectStore(OPS, { keyPath: "operationId" });
        ops.createIndex("owner", "owner");
        db.createObjectStore(DEVICE, { keyPath: "key" });
        db.createObjectStore(CACHE, { keyPath: "key" }).createIndex("owner", "owner");
        db.createObjectStore(ANALYTICS, { autoIncrement: true }).createIndex("owner", "owner");
        if (db.objectStoreNames.contains(V1_STORE)) {
          const old = tx.objectStore(V1_STORE);
          const all = old.getAll();
          all.onsuccess = () => {
            const rows = (all.result as V1Op[]).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
            rows.forEach((o, i) => ops.put(migrateV1(o, i + 1)));
            tx.objectStore(DEVICE).put({ key: "seq", value: rows.length });
            // Same transaction: if anything above failed, nothing is deleted.
            db.deleteObjectStore(V1_STORE);
          };
        }
      }
      if (version === 1 && from < 1) db.createObjectStore(V1_STORE, { keyPath: "operationId" });
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab loaded a newer app version: close so its upgrade can run.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("blocked"));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("abort"));
  });
}

function result<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export interface CachedCustomer {
  id: string;
  name: string;
  nameSearch: string;
  /** Last balance the server sent, with when: shown as "last known", never as current. */
  balanceMinor: number;
  creditLimitMinor: number | null;
  label: string;
  fetchedAt: number;
}

/** How long a cached snapshot may be shown at all (Phase 6 §31). */
export const CACHE_MAX_AGE_MS = 7 * 24 * 3_600_000;

export class LocalDb implements OpStore {
  private constructor(readonly db: IDBDatabase) {}

  static async open(factory?: IDBFactory): Promise<LocalDb> {
    return new LocalDb(await openDb(factory));
  }

  close() {
    this.db.close();
  }

  // ── operations ──────────────────────────────────────────────────────────
  async list(owner: string): Promise<SyncOp[]> {
    const tx = this.db.transaction(OPS, "readonly");
    const rows = await result(tx.objectStore(OPS).index("owner").getAll(owner) as IDBRequest<SyncOp[]>);
    return rows.sort((a, b) => a.seq - b.seq);
  }

  async get(operationId: string): Promise<SyncOp | undefined> {
    const tx = this.db.transaction(OPS, "readonly");
    return result(tx.objectStore(OPS).get(operationId) as IDBRequest<SyncOp | undefined>);
  }

  async putMany(ops: SyncOp[]): Promise<void> {
    if (!ops.length) return;
    const tx = this.db.transaction(OPS, "readwrite");
    const s = tx.objectStore(OPS);
    for (const o of ops) s.put(o);
    await done(tx);
  }

  /** Atomically gives the operation its device sequence number and stores it. */
  async add(op: Omit<SyncOp, "seq" | "displayId">): Promise<SyncOp> {
    const tx = this.db.transaction([OPS, DEVICE], "readwrite");
    const dev = tx.objectStore(DEVICE);
    const prev = await result(dev.get("seq") as IDBRequest<{ value: number } | undefined>);
    const seq = (prev?.value ?? 0) + 1;
    dev.put({ key: "seq", value: seq });
    const full: SyncOp = { ...op, seq, displayId: displayIdFor(op.deviceId, seq) };
    tx.objectStore(OPS).put(full);
    await done(tx);
    return full;
  }

  /**
   * Removes only what is safe to forget: synced operations after a day,
   * cancelled ones after a week. Queued, syncing, failed and conflict
   * operations are never purged.
   */
  async purge(owner: string, now = Date.now()): Promise<number> {
    const ops = await this.list(owner);
    const old = ops.filter(
      (o) =>
        (o.state === "synced" && now - Date.parse(o.syncedAt ?? o.lastAttemptAt ?? o.createdAt) > SYNCED_RETENTION_MS) ||
        (o.state === "cancelled" && now - Date.parse(o.lastAttemptAt ?? o.createdAt) > CANCELLED_RETENTION_MS),
    );
    if (!old.length) return 0;
    const tx = this.db.transaction(OPS, "readwrite");
    for (const o of old) tx.objectStore(OPS).delete(o.operationId);
    await done(tx);
    return old.length;
  }

  // ── device ──────────────────────────────────────────────────────────────
  private async getDevice<T>(key: string): Promise<T | undefined> {
    const tx = this.db.transaction(DEVICE, "readonly");
    const r = await result(tx.objectStore(DEVICE).get(key) as IDBRequest<{ value: T } | undefined>);
    return r?.value;
  }

  private async setDevice(key: string, value: unknown) {
    const tx = this.db.transaction(DEVICE, "readwrite");
    tx.objectStore(DEVICE).put({ key, value });
    await done(tx);
  }

  /** Random per-install id (Phase 6 §35). Keeps the Phase 2 id if one exists. */
  async deviceId(legacy?: string | null): Promise<string> {
    const tx = this.db.transaction(DEVICE, "readwrite");
    const s = tx.objectStore(DEVICE);
    const prev = await result(s.get("deviceId") as IDBRequest<{ value: string } | undefined>);
    const id = prev?.value ?? (legacy && /^[A-Za-z0-9_-]{8,64}$/.test(legacy) ? legacy : crypto.randomUUID().replace(/-/g, ""));
    if (!prev) s.put({ key: "deviceId", value: id });
    await done(tx);
    return id;
  }

  /** Last time the server confirmed this owner's session (offline policy, §38). */
  sessionVerifiedAt = (owner: string) => this.getDevice<number>(`verified:${owner}`);
  setSessionVerifiedAt = (owner: string, at: number) => this.setDevice(`verified:${owner}`, at);
  /** Who is signed in on this device (read by the offline page); null after logout. */
  currentOwner = () => this.getDevice<string | null>("currentOwner");
  setCurrentOwner = (owner: string | null) => this.setDevice("currentOwner", owner);

  // ── lease lock (fallback where the Web Locks API is missing) ────────────
  /** Compare-and-set in one readwrite transaction: IndexedDB serialises them. */
  async tryLease(name: string, holder: string, ttlMs: number, now = Date.now()): Promise<boolean> {
    const tx = this.db.transaction(DEVICE, "readwrite");
    const s = tx.objectStore(DEVICE);
    const cur = await result(s.get(`lease:${name}`) as IDBRequest<{ value: { holder: string; expiresAt: number } } | undefined>);
    const free = !cur || cur.value.expiresAt <= now || cur.value.holder === holder;
    if (free) s.put({ key: `lease:${name}`, value: { holder, expiresAt: now + ttlMs } });
    await done(tx);
    return free;
  }

  async releaseLease(name: string, holder: string): Promise<void> {
    const tx = this.db.transaction(DEVICE, "readwrite");
    const s = tx.objectStore(DEVICE);
    const cur = await result(s.get(`lease:${name}`) as IDBRequest<{ value: { holder: string } } | undefined>);
    if (cur?.value.holder === holder) s.delete(`lease:${name}`);
    await done(tx);
  }

  // ── read cache ──────────────────────────────────────────────────────────
  async cacheCustomers(owner: string, items: Omit<CachedCustomer, "fetchedAt">[], now = Date.now()): Promise<void> {
    if (!items.length) return;
    const tx = this.db.transaction(CACHE, "readwrite");
    const s = tx.objectStore(CACHE);
    for (const c of items) s.put({ key: `${owner}|customer|${c.id}`, owner, kind: "customer", value: { ...c, fetchedAt: now } });
    await done(tx);
  }

  async cachedCustomers(owner: string, now = Date.now()): Promise<CachedCustomer[]> {
    const tx = this.db.transaction(CACHE, "readonly");
    const rows = await result(tx.objectStore(CACHE).index("owner").getAll(owner) as IDBRequest<{ kind: string; value: CachedCustomer }[]>);
    return rows.filter((r) => r.kind === "customer" && now - r.value.fetchedAt < CACHE_MAX_AGE_MS).map((r) => r.value);
  }

  /** Invalidation (§32): after a posting, the cached balance is replaced by the server's, or dropped. */
  async updateCachedBalance(owner: string, accountId: string, balanceMinor: number | undefined, now = Date.now()): Promise<void> {
    const tx = this.db.transaction(CACHE, "readwrite");
    const s = tx.objectStore(CACHE);
    const key = `${owner}|customer|${accountId}`;
    const cur = await result(s.get(key) as IDBRequest<{ value: CachedCustomer } | undefined>);
    if (cur && balanceMinor !== undefined) s.put({ ...cur, value: { ...cur.value, balanceMinor, fetchedAt: now } });
    else if (cur) s.delete(key);
    await done(tx);
  }

  /** Logout / user switch (§40): read snapshots of that user go; queued operations stay, still owner-scoped. */
  async clearCache(owner: string): Promise<void> {
    const tx = this.db.transaction([CACHE, ANALYTICS], "readwrite");
    const keys = await result(tx.objectStore(CACHE).index("owner").getAllKeys(owner));
    for (const k of keys) tx.objectStore(CACHE).delete(k);
    const ak = await result(tx.objectStore(ANALYTICS).index("owner").getAllKeys(owner));
    for (const k of ak) tx.objectStore(ANALYTICS).delete(k);
    await done(tx);
  }

  // ── analytics queue (§48) ───────────────────────────────────────────────
  static readonly ANALYTICS_CAP = 200;
  async addEvent(owner: string, name: string, props?: Record<string, string | number | boolean>): Promise<void> {
    const tx = this.db.transaction(ANALYTICS, "readwrite");
    const s = tx.objectStore(ANALYTICS);
    const count = await result(s.count());
    // Bounded: the oldest product events are dropped first, never an operation.
    if (count >= LocalDb.ANALYTICS_CAP) {
      const first = await result(s.openCursor());
      first?.delete();
    }
    s.add({ owner, name, props, at: new Date().toISOString() });
    await done(tx);
  }

  async takeEvents(owner: string, limit = 20): Promise<{ key: IDBValidKey; name: string; props?: Record<string, string | number | boolean> }[]> {
    const tx = this.db.transaction(ANALYTICS, "readonly");
    const idx = tx.objectStore(ANALYTICS).index("owner");
    const [keys, values] = await Promise.all([result(idx.getAllKeys(owner, limit)), result(idx.getAll(owner, limit))]);
    return values.map((v: { name: string; props?: Record<string, string | number | boolean> }, i: number) => ({ key: keys[i]!, name: v.name, props: v.props }));
  }

  async deleteEvents(keys: IDBValidKey[]): Promise<void> {
    const tx = this.db.transaction(ANALYTICS, "readwrite");
    for (const k of keys) tx.objectStore(ANALYTICS).delete(k);
    await done(tx);
  }
}

/**
 * One sync runner per owner across tabs and windows (Phase 6 §46).
 * Web Locks where available (held until the run ends, released by the
 * browser if the tab dies); otherwise an IndexedDB lease that expires.
 */
export class DeviceLock implements SyncLock {
  constructor(
    private readonly local: LocalDb,
    private readonly name: string,
    private readonly holder: string = crypto.randomUUID(),
    private readonly ttlMs = 30_000,
    private readonly locks: LockManager | undefined = typeof navigator !== "undefined" ? navigator.locks : undefined,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T | "busy"> {
    if (this.locks) {
      return this.locks.request(`kredi-sync:${this.name}`, { ifAvailable: true }, async (lock) => (lock ? fn() : ("busy" as const)));
    }
    if (!(await this.local.tryLease(this.name, this.holder, this.ttlMs))) return "busy";
    const renew = setInterval(() => void this.local.tryLease(this.name, this.holder, this.ttlMs), this.ttlMs / 3);
    try {
      return await fn();
    } finally {
      clearInterval(renew);
      await this.local.releaseLease(this.name, this.holder);
    }
  }
}
