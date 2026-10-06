import "server-only";
import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { feeSchedules } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";
import { applyBps, assertMinor } from "./money";

/**
 * Fee engine (Phase 17 §20–§21). One place computes every fee, from a
 * versioned schedule effective at the time of the transaction. A schedule
 * is immutable (DB trigger): a new price is a new version, which closes the
 * previous one. Each settlement item stores the schedule id and version it
 * was computed with, so history is never recalculated with today's prices.
 *
 * No fee is charged by KREDI today: the only schedules are the payment
 * provider's processing fee (sandbox), used to CHECK the fee the provider
 * reports. Platform/subscription fees are ARCHITECTURALLY_READY_NOT_ACTIVATED.
 * Tax on fees: REQUIRES_LEGAL_REVIEW (stored on the schedule, never computed).
 */
export const FEE_TYPES = ["payment_processing", "platform", "subscription", "settlement", "refund"] as const;
export type FeeType = (typeof FEE_TYPES)[number];

export interface FeeQuote {
  feeMinor: number;
  scheduleId: string;
  version: number;
  method: string;
}

type Schedule = typeof feeSchedules.$inferSelect;

export function computeFee(s: Pick<Schedule, "method" | "bps" | "fixedMinor" | "minMinor" | "maxMinor">, amountMinor: number): number {
  const base = Math.abs(amountMinor);
  let fee = s.method === "fixed" ? s.fixedMinor : s.method === "bps" ? applyBps(base, s.bps) : applyBps(base, s.bps) + s.fixedMinor;
  fee = Math.max(fee, s.minMinor);
  if (s.maxMinor !== null) fee = Math.min(fee, s.maxMinor);
  return fee;
}

/** The schedule in force at `at` (half-open window [from, to)). */
export async function scheduleAt(db: Executor, feeType: FeeType, provider: string | null, at: Date): Promise<Schedule | null> {
  const [s] = await db
    .select()
    .from(feeSchedules)
    .where(
      and(
        eq(feeSchedules.feeType, feeType),
        provider === null ? isNull(feeSchedules.provider) : eq(feeSchedules.provider, provider),
        lte(feeSchedules.effectiveFrom, at),
        or(isNull(feeSchedules.effectiveTo), gt(feeSchedules.effectiveTo, at)),
      ),
    )
    .orderBy(desc(feeSchedules.version))
    .limit(1);
  return s ?? null;
}

export async function quoteFee(db: Executor, feeType: FeeType, provider: string | null, amountMinor: number, at: Date): Promise<FeeQuote | null> {
  const s = await scheduleAt(db, feeType, provider, at);
  return s ? { feeMinor: computeFee(s, amountMinor), scheduleId: s.id, version: s.version, method: s.method } : null;
}

export interface NewSchedule {
  feeType: FeeType;
  provider: string | null;
  method: "bps" | "fixed" | "bps_plus_fixed";
  bps?: number;
  fixedMinor?: number;
  minMinor?: number;
  maxMinor?: number | null;
  effectiveFrom: Date;
  note?: string;
}

/**
 * New version (finance.configure, step-up, audited). The open previous
 * version is closed at the new one's start; a start in the past is refused,
 * so a price change never reaches back into history.
 */
export async function createFeeSchedule(db: Db, actor: Actor | null, input: NewSchedule, opts: { allowPastStart?: boolean } = {}) {
  if (actor) requireAdminPermission(actor, "finance.configure");
  if (!opts.allowPastStart && input.effectiveFrom.getTime() < Date.now() - 60_000) throw new AppError("VALIDATION", { fields: { effectiveFrom: "in_the_past" } });
  for (const [k, v] of [["fixedMinor", input.fixedMinor], ["minMinor", input.minMinor]] as const) if (v !== undefined) assertMinor(v, k, { allowZero: true });
  if (input.maxMinor != null) assertMinor(input.maxMinor, "maxMinor", { allowZero: true });
  return db.transaction(async (tx) => {
    const [last] = await tx
      .select()
      .from(feeSchedules)
      .where(and(eq(feeSchedules.feeType, input.feeType), input.provider === null ? isNull(feeSchedules.provider) : eq(feeSchedules.provider, input.provider)))
      .orderBy(desc(feeSchedules.version))
      .limit(1)
      .for("update");
    if (last && last.effectiveFrom >= input.effectiveFrom) throw new AppError("VALIDATION", { fields: { effectiveFrom: "before_current_version" } });
    if (last && last.effectiveTo === null) await tx.update(feeSchedules).set({ effectiveTo: input.effectiveFrom }).where(eq(feeSchedules.id, last.id));
    const [row] = await tx
      .insert(feeSchedules)
      .values({
        feeType: input.feeType,
        provider: input.provider,
        version: (last?.version ?? 0) + 1,
        method: input.method,
        bps: input.bps ?? 0,
        fixedMinor: input.fixedMinor ?? 0,
        minMinor: input.minMinor ?? 0,
        maxMinor: input.maxMinor ?? null,
        effectiveFrom: input.effectiveFrom,
        note: input.note ?? null,
        createdBy: actor?.userId ?? null,
      })
      .returning();
    await writeAudit(tx, {
      shopId: null,
      actorUserId: actor?.userId ?? null,
      action: "finance.fee_schedule_created",
      entityType: "fee_schedule",
      entityId: row!.id,
      requestId: actor?.requestId ?? null,
      metadata: { feeType: input.feeType, provider: input.provider, version: row!.version, method: input.method, bps: row!.bps, fixedMinor: row!.fixedMinor, previousVersion: last?.version ?? null },
    });
    return row!;
  });
}

export async function listFeeSchedules(db: Executor) {
  return db.select().from(feeSchedules).orderBy(feeSchedules.feeType, feeSchedules.provider, sql`${feeSchedules.version} desc`).limit(200);
}
