import "server-only";
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

/**
 * Fixed-window counters in PostgreSQL (Phase 16 §25). One atomic upsert per
 * check, so the limit holds across any number of application instances (no
 * in-memory counters). One row per bucket per window; old windows are
 * deleted by the maintenance job (purgeRateLimitCounters).
 *
 * Buckets never contain a raw phone number or token: callers pass ids or
 * hashes.
 */
export interface LimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSec: number;
}

export async function consume(db: Executor, bucket: string, limit: number, windowSec: number): Promise<LimitResult> {
  const res = (await db.execute(sql`
    insert into rate_limit_counters (bucket, window_start, count)
    values (${bucket}, to_timestamp(floor(extract(epoch from now()) / ${windowSec}) * ${windowSec}), 1)
    on conflict (bucket, window_start) do update set count = rate_limit_counters.count + 1
    returning count, ceil(extract(epoch from window_start) + ${windowSec} - extract(epoch from now()))::int as "retryAfter"`)) as unknown as {
    rows: { count: number; retryAfter: number }[];
  };
  const row = res.rows[0]!;
  const count = Number(row.count);
  return { allowed: count <= limit, count, limit, retryAfterSec: Math.max(1, Number(row.retryAfter)) };
}

export async function purgeRateLimitCounters(db: Executor): Promise<number> {
  const a = (await db.execute(sql`delete from rate_limit_counters where window_start < now() - interval '2 days'`)) as unknown as { affectedRows?: number; rowCount?: number };
  const b = (await db.execute(sql`delete from rate_limits where created_at < now() - interval '2 days'`)) as unknown as { affectedRows?: number; rowCount?: number };
  return (a.affectedRows ?? a.rowCount ?? 0) + (b.affectedRows ?? b.rowCount ?? 0);
}

/**
 * Platform defaults (per minute). Generous for a person at a till (a busy
 * cashier posts a handful of operations per minute) and bounded for
 * scripts. API keys get a per-key and a per-shop bucket so one integration
 * cannot starve the others of the same tenant, or the platform.
 */
export const LIMITS = {
  actorWritePerMin: Number(process.env.KREDI_LIMIT_ACTOR_WRITES ?? 300),
  actorReadPerMin: Number(process.env.KREDI_LIMIT_ACTOR_READS ?? 1_200),
  apiKeyPerMin: Number(process.env.KREDI_LIMIT_API_KEY ?? 120),
  apiShopPerMin: Number(process.env.KREDI_LIMIT_API_SHOP ?? 600),
} as const;
