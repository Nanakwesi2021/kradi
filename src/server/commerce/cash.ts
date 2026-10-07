import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db, Executor, Tx } from "../db/client";
import { cashMovements, cashRegisters, cashSessions } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { commerceSetting, requireFeature } from "./config";

/**
 * Cash management (Phase 20 §37–§39). A register belongs to a shop; a session
 * is one cashier's shift on it (opening float → closing count). Every cash
 * event is an immutable `cash_movements` row. The expected amount is computed
 * from the movements, never typed:
 *
 *   expected = opening float + cash sales + cash added − cash removed − cash refunds
 *
 * The count is compared to it; the variance is stored, never "fixed". A
 * variance at or above the review threshold must be reviewed by a manager.
 * Cash management records what happened in the drawer: it does not move
 * money and never touches a customer balance.
 */

export async function listRegisters(db: Executor, ctx: MerchantContext) {
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.operate");
  const regs = await db.select().from(cashRegisters).where(and(eq(cashRegisters.shopId, ctx.shop.id), eq(cashRegisters.status, "active"))).orderBy(asc(cashRegisters.name));
  const open = await db.select().from(cashSessions).where(and(eq(cashSessions.shopId, ctx.shop.id), eq(cashSessions.status, "open")));
  return regs.map((r) => ({ ...r, openSession: open.find((s) => s.registerId === r.id) ?? null }));
}

export async function createRegister(db: Db, ctx: MerchantContext, name: string) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.review");
  try {
    const [r] = await db.insert(cashRegisters).values({ shopId: ctx.shop.id, name: name.trim().slice(0, 40) }).returning();
    return r!;
  } catch (e) {
    if (isUniqueViolation(e, "cash_registers_name_uq")) throw new AppError("CONFLICT", { fields: { name: "taken" } });
    throw e;
  }
}

export async function openSession(db: Db, ctx: MerchantContext, input: { registerId: string; openingFloatMinor: number }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.operate");
  if (!Number.isSafeInteger(input.openingFloatMinor) || input.openingFloatMinor < 0 || input.openingFloatMinor > 100_000_000) throw new AppError("VALIDATION", { fields: { openingFloatMinor: "non_negative_integer" } });
  const [reg] = await db.select().from(cashRegisters).where(and(eq(cashRegisters.id, input.registerId), eq(cashRegisters.shopId, ctx.shop.id), eq(cashRegisters.status, "active"))).limit(1);
  if (!reg) throw new AppError("NOT_FOUND");
  try {
    return await db.transaction(async (tx) => {
      const [s] = await tx.insert(cashSessions).values({ shopId: ctx.shop.id, registerId: reg.id, openedBy: ctx.userId, openingFloatMinor: input.openingFloatMinor }).returning();
      await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.cash_session_opened", entityType: "cash_session", entityId: s!.id, requestId: ctx.requestId, metadata: { registerId: reg.id, openingFloatMinor: input.openingFloatMinor } });
      return s!;
    });
  } catch (e) {
    if (isUniqueViolation(e, "cash_sessions_one_open_uq")) throw new AppError("INVALID_STATE", { reason: "register_already_open" });
    throw e;
  }
}

/** An open session of this shop, locked for the rest of the transaction. */
export async function lockOpenSession(tx: Tx, shopId: string, sessionId: string) {
  const [s] = await tx.select().from(cashSessions).where(and(eq(cashSessions.id, sessionId), eq(cashSessions.shopId, shopId))).limit(1).for("update");
  if (!s) throw new AppError("NOT_FOUND");
  if (s.status !== "open") throw new AppError("INVALID_STATE", { reason: "cash_session_closed" });
  return s;
}

/** Records one cash event in a session. Idempotent per (session, operation id). Used by sales, returns and the drawer screen. */
export async function recordCashMovement(tx: Tx, ctx: MerchantContext, m: { sessionId: string; type: "sale" | "refund" | "add" | "remove"; amountMinor: number; operationId: string; saleId?: string; returnId?: string; reason?: string }) {
  await lockOpenSession(tx, ctx.shop.id, m.sessionId);
  if (!Number.isSafeInteger(m.amountMinor) || m.amountMinor <= 0) throw new AppError("VALIDATION", { fields: { amountMinor: "positive_integer" } });
  const [prev] = await tx.select().from(cashMovements).where(and(eq(cashMovements.sessionId, m.sessionId), eq(cashMovements.operationId, m.operationId))).limit(1);
  if (prev) {
    if (prev.amountMinor !== m.amountMinor || prev.type !== m.type) throw new AppError("IDEMPOTENCY_MISMATCH");
    return { movement: prev, replayed: true };
  }
  const [row] = await tx
    .insert(cashMovements)
    .values({ sessionId: m.sessionId, shopId: ctx.shop.id, type: m.type, amountMinor: m.amountMinor, saleId: m.saleId ?? null, returnId: m.returnId ?? null, reason: m.reason ?? null, operationId: m.operationId, actorUserId: ctx.userId })
    .returning();
  return { movement: row!, replayed: false };
}

/** Drawer adds and removals (change brought in, cash taken to the bank). Reason required; audited. */
export async function drawerMovement(db: Db, ctx: MerchantContext, input: { sessionId: string; type: "add" | "remove"; amountMinor: number; reason: string; operationId: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.operate");
  if (!input.reason || input.reason.trim().length < 3) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  return db.transaction(async (tx) => {
    const r = await recordCashMovement(tx, ctx, { ...input, reason: input.reason.trim() });
    if (!r.replayed) await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.cash_movement", entityType: "cash_session", entityId: input.sessionId, requestId: ctx.requestId, metadata: { type: input.type, amountMinor: input.amountMinor, reason: input.reason.trim() } });
    return { id: r.movement.id, replayed: r.replayed, ...(await sessionTotals(tx, input.sessionId)) };
  });
}

export async function sessionTotals(db: Executor, sessionId: string) {
  const [s] = await db.select({ float: cashSessions.openingFloatMinor }).from(cashSessions).where(eq(cashSessions.id, sessionId)).limit(1);
  const [t] = await db
    .select({
      sales: sql<string>`coalesce(sum(${cashMovements.amountMinor}) filter (where ${cashMovements.type} = 'sale'), 0)`,
      refunds: sql<string>`coalesce(sum(${cashMovements.amountMinor}) filter (where ${cashMovements.type} = 'refund'), 0)`,
      added: sql<string>`coalesce(sum(${cashMovements.amountMinor}) filter (where ${cashMovements.type} = 'add'), 0)`,
      removed: sql<string>`coalesce(sum(${cashMovements.amountMinor}) filter (where ${cashMovements.type} = 'remove'), 0)`,
    })
    .from(cashMovements)
    .where(eq(cashMovements.sessionId, sessionId));
  const salesMinor = Number(t?.sales ?? 0), refundsMinor = Number(t?.refunds ?? 0), addedMinor = Number(t?.added ?? 0), removedMinor = Number(t?.removed ?? 0);
  const openingFloatMinor = s?.float ?? 0;
  return { openingFloatMinor, salesMinor, refundsMinor, addedMinor, removedMinor, expectedMinor: openingFloatMinor + salesMinor + addedMinor - removedMinor - refundsMinor };
}

/** Close with a physical count. Expected comes from the movements; the variance is recorded as is. */
export async function closeSession(db: Db, ctx: MerchantContext, sessionId: string, input: { countedMinor: number }) {
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.operate");
  if (!Number.isSafeInteger(input.countedMinor) || input.countedMinor < 0) throw new AppError("VALIDATION", { fields: { countedMinor: "non_negative_integer" } });
  const threshold = (await commerceSetting(db, ctx.shop.merchantId, ctx.shop.id, "cash_variance_review_minor")).value;
  return db.transaction(async (tx) => {
    await lockOpenSession(tx, ctx.shop.id, sessionId);
    const totals = await sessionTotals(tx, sessionId);
    const variance = input.countedMinor - totals.expectedMinor;
    const review = Math.abs(variance) >= threshold && variance !== 0 ? "required" : "none";
    const [s] = await tx
      .update(cashSessions)
      .set({ status: "closed", closedBy: ctx.userId, closedAt: new Date(), countedMinor: input.countedMinor, expectedMinor: totals.expectedMinor, varianceMinor: variance, reviewStatus: review })
      .where(eq(cashSessions.id, sessionId))
      .returning();
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.cash_session_closed", entityType: "cash_session", entityId: sessionId, requestId: ctx.requestId, metadata: { ...totals, countedMinor: input.countedMinor, varianceMinor: variance, reviewRequired: review === "required", thresholdMinor: threshold } });
    return { ...s!, totals };
  });
}

/** A manager reviews a large variance (never their own closing). The figures do not change. */
export async function reviewSession(db: Db, ctx: MerchantContext, sessionId: string, note: string) {
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.review");
  if (!note || note.trim().length < 3) throw new AppError("VALIDATION", { fields: { note: "required" } });
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(cashSessions).where(and(eq(cashSessions.id, sessionId), eq(cashSessions.shopId, ctx.shop.id))).limit(1).for("update");
    if (!s) throw new AppError("NOT_FOUND");
    if (s.reviewStatus !== "required") throw new AppError("INVALID_STATE", { reviewStatus: s.reviewStatus });
    if (s.closedBy === ctx.userId) throw new AppError("FORBIDDEN", { reason: "four_eyes" });
    const [u] = await tx.update(cashSessions).set({ reviewStatus: "reviewed", reviewedBy: ctx.userId, reviewNote: note.trim(), reviewedAt: new Date() }).where(eq(cashSessions.id, sessionId)).returning();
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.cash_session_reviewed", entityType: "cash_session", entityId: sessionId, requestId: ctx.requestId, metadata: { varianceMinor: s.varianceMinor, note: note.trim() } });
    return u!;
  });
}

export async function sessionDetail(db: Executor, ctx: MerchantContext, sessionId: string) {
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.operate");
  const [s] = await db.select().from(cashSessions).where(and(eq(cashSessions.id, sessionId), eq(cashSessions.shopId, ctx.shop.id))).limit(1);
  if (!s) throw new AppError("NOT_FOUND");
  const movements = await db.select().from(cashMovements).where(eq(cashMovements.sessionId, sessionId)).orderBy(desc(cashMovements.createdAt)).limit(200);
  return { session: s, totals: await sessionTotals(db, sessionId), movements };
}

export async function recentSessions(db: Executor, ctx: MerchantContext) {
  await requireFeature(db, ctx, "cash");
  await requirePermission(db, ctx, "cash.operate");
  return db.select().from(cashSessions).where(eq(cashSessions.shopId, ctx.shop.id)).orderBy(desc(cashSessions.openedAt)).limit(30);
}
