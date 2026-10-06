import "server-only";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { idempotencyRecords } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { inc } from "../metrics";

/**
 * Central idempotency for financial mutations outside the credit ledger
 * (Phase 17 §11): refunds, reconciliation actions, adjustments, settlement
 * imports, fee and limit changes. The credit ledger keeps its own, older
 * mechanism (unique (shop, operation id) + payload comparison), which is
 * equivalent and battle-tested; both are documented in FINANCIAL_INTEGRITY.md.
 *
 * Contract:
 * - same (scope, operation, key) + same request → the first result, again;
 * - same key + different request → IDEMPOTENCY_MISMATCH (409), nothing runs;
 * - concurrent duplicates → exactly one runs; the others get CONFLICT
 *   ("in_progress") and retry later, then receive the stored result;
 * - a failed run is recorded as failed and may be retried with the same key
 *   (the work itself must therefore be safe to re-run: every financial step
 *   behind it is conditional or uniquely keyed).
 */
export interface IdemScope {
  scope: string; // "admin", a shop id, "system:<job>"
  operation: string;
  key: string;
  actorId?: string | null;
  organizationId?: string | null;
  shopId?: string | null;
}

export function requestHash(payload: unknown): string {
  const canon = (v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
      : Array.isArray(v)
        ? v.map(canon)
        : v;
  return createHash("sha256").update(JSON.stringify(canon(payload) ?? null)).digest("hex");
}

export async function idempotent<T extends { reference?: string | null }>(db: Db, s: IdemScope, payload: unknown, run: () => Promise<T>): Promise<T & { replayed: boolean }> {
  if (!s.key || s.key.length < 8 || s.key.length > 200) throw new AppError("VALIDATION", { fields: { idempotencyKey: "required" } });
  const hash = requestHash(payload);
  const where = and(eq(idempotencyRecords.scope, s.scope), eq(idempotencyRecords.operation, s.operation), eq(idempotencyRecords.key, s.key));
  const read = async () => (await db.select().from(idempotencyRecords).where(where).limit(1))[0];

  let claimed = false;
  try {
    await db.insert(idempotencyRecords).values({ scope: s.scope, operation: s.operation, key: s.key, actorId: s.actorId ?? null, organizationId: s.organizationId ?? null, shopId: s.shopId ?? null, requestHash: hash });
    claimed = true;
  } catch (e) {
    if (!isUniqueViolation(e, "idempotency_records_key_uq")) throw e;
  }
  if (!claimed) {
    const existing = await read();
    if (!existing) throw new AppError("CONFLICT", { reason: "idempotency_in_progress" });
    if (existing.requestHash !== hash) {
      inc("idempotency_conflicts");
      throw new AppError("IDEMPOTENCY_MISMATCH");
    }
    if (existing.status === "succeeded") return { ...(existing.response as T), replayed: true };
    if (existing.status === "in_progress") throw new AppError("CONFLICT", { reason: "idempotency_in_progress" });
    // failed → retry: take the record back atomically (one retrier wins).
    const [again] = await db.update(idempotencyRecords).set({ status: "in_progress", completedAt: null }).where(and(where, eq(idempotencyRecords.status, "failed"))).returning({ id: idempotencyRecords.id });
    if (!again) throw new AppError("CONFLICT", { reason: "idempotency_in_progress" });
  }
  try {
    const out = await run();
    await db
      .update(idempotencyRecords)
      .set({ status: "succeeded", response: out as never, resultReference: out?.reference ?? null, completedAt: new Date() })
      .where(where);
    return { ...out, replayed: false };
  } catch (e) {
    await db.update(idempotencyRecords).set({ status: "failed", response: { error: e instanceof AppError ? e.code : "INTERNAL" }, completedAt: new Date() }).where(where);
    throw e;
  }
}

/** Stuck in_progress records (crashed process) older than `minutes` become failed so they can be retried. */
export async function releaseStaleIdempotency(db: Db, minutes = 15): Promise<number> {
  const rows = await db
    .update(idempotencyRecords)
    .set({ status: "failed", response: { error: "abandoned" }, completedAt: new Date() })
    .where(and(eq(idempotencyRecords.status, "in_progress"), sql`${idempotencyRecords.createdAt} < now() - make_interval(mins => ${minutes})`))
    .returning({ id: idempotencyRecords.id });
  return rows.length;
}
