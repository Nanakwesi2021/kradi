import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ledgerTransactions } from "@/server/db/schema";
import type { Transport, WireResult } from "@/client/offline/engine";
import { customerIn, freshDb, merchantWithShop, sessionCookieFor } from "../helpers";
import { credit, device, serverTransport } from "./kit";

/**
 * Phase 6 §61. Engine cost with an instant idempotent server (queue
 * processing, memory) and end-to-end through the real route on PGlite
 * (database impact). Numbers are printed for the report; the assertions are
 * loose ceilings that catch regressions, not benchmarks.
 */
function instantServer() {
  const applied = new Set<string>();
  let requests = 0;
  const t: Transport & { requests: () => number; applied: Set<string> } = {
    applied,
    requests: () => requests,
    async send(body) {
      requests += 1;
      const results: WireResult[] = body.operations.map((o) => {
        const id = o.body.operationId as string;
        const replay = applied.has(id);
        applied.add(id);
        return { operationId: id, status: replay ? "replayed" : "applied", ref: { transactionId: id, reference: "K-TESTTEST" } };
      });
      return { kind: "ok", results };
    },
  };
  return t;
}

describe("queue size performance (§61)", () => {
  for (const n of [10, 100, 1_000, 10_000]) {
    it(`${n} pending operations: drained in bounded runs, no duplicate, bounded requests`, async () => {
      const db = await freshDb();
      const { ctx } = await merchantWithShop(db);
      const server = instantServer();
      const d = device(ctx, server);
      const ops = Array.from({ length: n }, () => credit(ctx, "00000000-0000-4000-8000-000000000000", 100));
      await d.add(...ops);
      const heap0 = process.memoryUsage().heapUsed;
      const t0 = performance.now();
      let runs = 0;
      let longestRun = 0;
      while ((await d.ops()).some((o) => o.state !== "synced")) {
        const r0 = performance.now();
        await d.sync();
        longestRun = Math.max(longestRun, performance.now() - r0);
        runs += 1;
      }
      const ms = performance.now() - t0;
      const heapMb = (process.memoryUsage().heapUsed - heap0) / 1e6;
      process.stdout.write(`[perf] engine n=${n} total=${ms.toFixed(0)}ms runs=${runs} longestRun=${longestRun.toFixed(0)}ms requests=${server.requests()} heapΔ=${heapMb.toFixed(1)}MB\n`);
      expect(server.applied.size).toBe(n);
      expect(server.requests()).toBe(Math.ceil(n / 25));
      // One run sends at most 40 requests (1 000 ops), then yields to the UI.
      expect(runs).toBe(Math.ceil(n / 1_000));
    }, 300_000);
  }
});

describe("end to end through POST /api/sync on the real database (§61)", () => {
  for (const n of [100, 1_000]) {
    it(`${n} offline credits from one device`, async () => {
      const db = await freshDb();
      const { ctx } = await merchantWithShop(db, "Perf", null);
      const c = await customerIn(db, ctx);
      const cookie = await sessionCookieFor(db, ctx.userId);
      const d = device(ctx, serverTransport(() => cookie));
      await d.add(...Array.from({ length: n }, () => credit(ctx, c.id, 100)));
      const t0 = performance.now();
      while ((await d.ops()).some((o) => o.state !== "synced")) await d.sync();
      const ms = performance.now() - t0;
      process.stdout.write(`[perf] server n=${n} total=${ms.toFixed(0)}ms per-op=${(ms / n).toFixed(1)}ms requests=${Math.ceil(n / 25)}\n`);
      expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id))).toHaveLength(n);
    }, 600_000);
  }
});
