import type { ErrorCode } from "@/lib/errors";
import { LOCAL_SCHEMA_VERSION, APP_VERSION, SYNC_BATCH_MAX, SYNC_PROTOCOL } from "@/lib/sync-protocol";
import { backoffMs, MAX_SERVER_ATTEMPTS, shopOf, type OpResult, type SyncOp } from "./model";

/**
 * The one synchronization engine (Phase 6 §15). Screens never send queued
 * operations themselves: they enqueue, and this engine sends.
 *
 *   store (IndexedDB) → lock (one runner per user and device) → batch in
 *   priority/creation order, dependencies first → POST /api/sync →
 *   per-operation result → store.
 *
 * Pure TypeScript: storage, network and lock are injected, so the same code
 * runs in the browser and in the tests against the real API routes.
 */

export interface OpStore {
  list(owner: string): Promise<SyncOp[]>;
  putMany(ops: SyncOp[]): Promise<void>;
}

/** Runs `fn` only if no other runner (tab, window, worker) holds the lock. */
export interface SyncLock {
  run<T>(fn: () => Promise<T>): Promise<T | "busy">;
}

export interface WireOperation {
  kind: SyncOp["kind"];
  accountId?: string;
  accountRef?: string;
  transactionId?: string;
  body: Record<string, unknown>;
}

export interface SyncRequestBody {
  protocol: number;
  /** Phase 13: the shop this queue belongs to (from the owner key); the server refuses any other shop. */
  shopId?: string;
  deviceId: string;
  appVersion: string;
  localSchemaVersion: number;
  queue: { size: number; oldestCreatedAt?: string };
  operations: WireOperation[];
}

export type WireResult =
  | { operationId: string; status: "applied" | "replayed"; ref: OpResult }
  | { operationId: string; status: "rejected"; code: ErrorCode; details?: Record<string, unknown> }
  | { operationId: string; status: "error"; code: "INTERNAL" };

export type TransportResult =
  | { kind: "ok"; results: WireResult[] }
  /** No answer: offline, DNS, connection reset. The server may or may not have applied it. */
  | { kind: "network" }
  /** No answer in time. Ambiguous: never treated as a failure of the operation. */
  | { kind: "timeout" }
  /** Session missing or expired: sign in again, then the same operations are sent. */
  | { kind: "auth" }
  /** The user may no longer act for this shop (removed, suspended). */
  | { kind: "forbidden"; code: ErrorCode }
  /** Phase 13: the session works in another shop, or this device was revoked for this shop. Kept queued, never replayed elsewhere. */
  | { kind: "context" }
  | { kind: "version"; details?: Record<string, unknown> }
  /** The request as a whole was refused as malformed. */
  | { kind: "invalid" }
  /** 5xx, rate limited… transient. */
  | { kind: "server"; code: ErrorCode };

export interface Transport {
  send(body: SyncRequestBody): Promise<TransportResult>;
}

export interface EngineDeps {
  store: OpStore;
  transport: Transport;
  lock: SyncLock;
  owner: string;
  deviceId: string;
  now?: () => number;
  random?: () => number;
  /** Ignore backoff delays (reconnect event, "Try again now"). Never revives FAILED. */
  ignoreBackoff?: boolean;
  /** Requests per run; a larger queue continues in the next run so the UI never freezes. */
  maxBatches?: number;
  batchSize?: number;
}

export type StopReason = "network" | "timeout" | "auth" | "forbidden" | "version" | "server" | "context";

export interface RunReport {
  status: "busy" | "done" | "stopped";
  reason?: StopReason;
  requests: number;
  synced: number;
  conflicts: number;
  failed: number;
  /** Operations still queued for this owner after the run. */
  remaining: number;
  /** Earliest time a queued operation may be retried (for the scheduler). */
  nextAttemptAt?: number;
}

function wire(op: SyncOp, target: { accountId?: string; accountRef?: string }): WireOperation {
  if (op.kind === "createCustomer" || op.kind === "cashSale") return { kind: op.kind, body: op.body };
  if (op.kind === "reversal") return { kind: op.kind, transactionId: op.transactionId, body: op.body };
  return { kind: op.kind, ...target, body: op.body };
}

const byOrder = (a: SyncOp, b: SyncOp) => a.priority - b.priority || a.seq - b.seq;

export async function runSync(d: EngineDeps): Promise<RunReport> {
  const now = d.now ?? Date.now;
  const report: RunReport = { status: "done", requests: 0, synced: 0, conflicts: 0, failed: 0, remaining: 0 };
  const out = await d.lock.run(async () => {
    let batchLimit = d.batchSize ?? SYNC_BATCH_MAX;
    // Read once per run (O(n)); batches then work on these records in memory.
    // Operations recorded meanwhile by another tab are picked up next run.
    const all = (await d.store.list(d.owner)).sort(byOrder);
    const byId = new Map(all.map((o) => [o.operationId, o]));
    // Crash recovery (§59): we hold the lock, so anything still "syncing"
    // was left by a run that died. Same key on resend: no duplicate.
    const recovered = all.filter((o) => o.state === "syncing");
    for (const o of recovered) o.state = "queued";
    if (recovered.length) await d.store.putMany(recovered);
    for (let n = 0; n < (d.maxBatches ?? 40); n++) {
      const changed: SyncOp[] = [];

      const t = now();
      const eligible = all.filter((o) => o.state === "queued" && (d.ignoreBackoff || (o.nextAttemptAt ?? 0) <= t));
      const batch: { op: SyncOp; target: { accountId?: string; accountRef?: string } }[] = [];
      const inBatch = new Set<string>();
      for (const op of eligible) {
        if (batch.length >= batchLimit) break;
        let target: { accountId?: string; accountRef?: string } = { accountId: op.accountId };
        if (op.dependsOn && !op.accountId) {
          const parent = byId.get(op.dependsOn);
          if (!parent) {
            Object.assign(op, { state: "conflict", error: { code: "DEPENDENCY_MISSING" } });
            changed.push(op);
            continue;
          }
          if (parent.state === "cancelled" && !parent.resolvedWith) {
            Object.assign(op, { state: "conflict", error: { code: "DEPENDENCY_CANCELLED" } });
            changed.push(op);
            continue;
          }
          const parentAccount = parent.resolvedWith?.accountId ?? (parent.state === "synced" ? parent.result?.accountId : undefined);
          if (parentAccount) {
            op.accountId = parentAccount;
            target = { accountId: parentAccount };
            changed.push(op);
          } else if (inBatch.has(parent.operationId)) {
            target = { accountRef: parent.operationId };
          } else continue; // blocked until the customer exists on the server
        }
        batch.push({ op, target });
        inBatch.add(op.operationId);
      }
      if (changed.length) await d.store.putMany(changed);
      if (batch.length === 0) break;

      const sentAt = new Date(now()).toISOString();
      for (const { op } of batch) Object.assign(op, { state: "syncing", lastAttemptAt: sentAt });
      await d.store.putMany(batch.map((b) => b.op));

      const waiting = all.filter((o) => o.state === "queued" || o.state === "syncing");
      const oldest = waiting.reduce<string | undefined>((m, o) => (!m || o.createdAt < m ? o.createdAt : m), undefined);
      report.requests += 1;
      const res = await d.transport.send({
        protocol: SYNC_PROTOCOL,
        ...(shopOf(d.owner) ? { shopId: shopOf(d.owner)! } : {}),
        deviceId: d.deviceId,
        appVersion: APP_VERSION,
        localSchemaVersion: LOCAL_SCHEMA_VERSION,
        queue: { size: waiting.length, ...(oldest ? { oldestCreatedAt: oldest } : {}) },
        operations: batch.map((b) => wire(b.op, b.target)),
      });

      const ops = batch.map((b) => b.op);
      if (res.kind === "network" || res.kind === "timeout") {
        // Outcome unknown: keep it queued with the same key. A later request
        // either applies it or gets the already-posted result back.
        for (const o of ops) {
          o.networkAttempts += 1;
          Object.assign(o, { state: "queued", nextAttemptAt: now() + backoffMs(o.networkAttempts, d.random) });
        }
        await d.store.putMany(ops);
        return { status: "stopped" as const, reason: res.kind };
      }
      if (res.kind === "auth" || res.kind === "version" || res.kind === "context") {
        for (const o of ops) o.state = "queued";
        await d.store.putMany(ops);
        return { status: "stopped" as const, reason: res.kind };
      }
      if (res.kind === "forbidden") {
        for (const o of ops) Object.assign(o, { state: "conflict", error: { code: res.code } });
        report.conflicts += ops.length;
        await d.store.putMany(ops);
        return { status: "stopped" as const, reason: "forbidden" as const };
      }
      if (res.kind === "invalid") {
        if (ops.length > 1) {
          // Find the malformed one: send one at a time for the rest of this run.
          for (const o of ops) o.state = "queued";
          await d.store.putMany(ops);
          batchLimit = 1;
          continue;
        }
        Object.assign(ops[0]!, { state: "conflict", error: { code: "VALIDATION" } });
        report.conflicts += 1;
        await d.store.putMany(ops);
        continue;
      }
      if (res.kind === "server") {
        for (const o of ops) serverFailure(o, now(), d.random, report);
        await d.store.putMany(ops);
        return { status: "stopped" as const, reason: "server" as const };
      }

      const results = new Map(res.results.map((r) => [r.operationId, r]));
      const rejectedInBatch = new Set(res.results.filter((r) => r.status === "rejected").map((r) => r.operationId));
      for (const { op, target } of batch) {
        const r = results.get(op.operationId);
        if (!r) {
          op.state = "queued";
          continue;
        }
        if (r.status === "applied" || r.status === "replayed") {
          Object.assign(op, {
            state: "synced",
            result: r.ref,
            accountId: op.accountId ?? r.ref.accountId,
            syncedAt: new Date(now()).toISOString(),
            error: undefined,
            nextAttemptAt: undefined,
          });
          report.synced += 1;
        } else if (r.status === "error") {
          serverFailure(op, now(), d.random, report);
        } else if (r.status === "rejected" && r.code === "NOT_FOUND" && r.details?.reason === "dependency" && target.accountRef && rejectedInBatch.has(target.accountRef)) {
          // Its customer was refused in this same request: wait for that decision.
          op.state = "queued";
        } else if (r.status === "rejected") {
          op.attempts += 1;
          Object.assign(op, { state: "conflict", error: { code: r.code, details: r.details } });
          report.conflicts += 1;
        }
      }
      await d.store.putMany(ops);
    }
    return { status: "done" as const };
  });

  if (out === "busy") return { ...report, status: "busy" };
  const after = await d.store.list(d.owner);
  const queued = after.filter((o) => o.state === "queued");
  return {
    ...report,
    ...out,
    remaining: queued.length,
    nextAttemptAt: queued.reduce<number | undefined>((m, o) => (o.nextAttemptAt !== undefined && (m === undefined || o.nextAttemptAt < m) ? o.nextAttemptAt : m), undefined),
  };
}

function serverFailure(o: SyncOp, now: number, random: (() => number) | undefined, report: RunReport) {
  o.attempts += 1;
  if (o.attempts >= MAX_SERVER_ATTEMPTS) {
    // Kept on the device and shown as "could not be sent"; never deleted.
    Object.assign(o, { state: "failed", error: { code: "INTERNAL" }, nextAttemptAt: undefined });
    report.failed += 1;
  } else {
    Object.assign(o, { state: "queued", error: { code: "INTERNAL" }, nextAttemptAt: now + backoffMs(o.attempts, random) });
  }
}

/** In-process lock (tests, and the fallback inside one tab). */
export class MemoryLock implements SyncLock {
  private held = false;
  async run<T>(fn: () => Promise<T>): Promise<T | "busy"> {
    if (this.held) return "busy";
    this.held = true;
    try {
      return await fn();
    } finally {
      this.held = false;
    }
  }
}

/** In-memory store (tests). Returns copies, like IndexedDB does. */
export class MemoryStore implements OpStore {
  readonly rows = new Map<string, SyncOp>();
  async list(owner: string) {
    return [...this.rows.values()].filter((o) => o.owner === owner).map((o) => structuredClone(o));
  }
  async putMany(ops: SyncOp[]) {
    for (const o of ops) this.rows.set(o.operationId, structuredClone(o));
  }
}
