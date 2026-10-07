import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { intelligenceFeedback, intelligencePredictions } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import type { Actor, MerchantContext } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";

/**
 * Intelligence feedback (Phase 18 §58). Stored apart from what it is about:
 * feedback never edits a prediction, an anomaly, an exception or any
 * financial record. It feeds evaluation (per model version) only.
 * One verdict per person per subject.
 */
export type Verdict = "correct" | "incorrect" | "not_useful" | "false_positive" | "missing_context";
export const VERDICTS: readonly Verdict[] = ["correct", "incorrect", "not_useful", "false_positive", "missing_context"];

async function save(db: Db, row: typeof intelligenceFeedback.$inferInsert, requestId: string | null) {
  try {
    const [f] = await db.insert(intelligenceFeedback).values(row).returning();
    await writeAudit(db, { shopId: row.shopId ?? null, actorUserId: row.userId, action: "intelligence.feedback_recorded", entityType: row.subjectType, entityId: row.subjectId, requestId, metadata: { verdict: row.verdict, modelId: row.modelId ?? null, modelVersion: row.modelVersion ?? null } });
    return f!;
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("CONFLICT", { reason: "feedback_already_given" });
    throw e;
  }
}

/** Admin feedback on a stored prediction or a reconciliation suggestion. */
export async function adminFeedback(db: Db, actor: Actor, input: { subjectType: "prediction" | "reconciliation_suggestion"; subjectId: string; verdict: Verdict; note?: string }) {
  requireAdminPermission(actor, input.subjectType === "prediction" ? "intelligence.review" : "finance.view");
  let model: { modelId: string | null; modelVersion: string | null; shopId: string | null } = { modelId: input.subjectType === "reconciliation_suggestion" ? "reconciliation-priority" : null, modelVersion: input.subjectType === "reconciliation_suggestion" ? "recon-priority/1" : null, shopId: null };
  if (input.subjectType === "prediction") {
    const [p] = await db.select({ modelId: intelligencePredictions.modelId, modelVersion: intelligencePredictions.modelVersion, shopId: intelligencePredictions.shopId }).from(intelligencePredictions).where(eq(sql`${intelligencePredictions.id}::text`, input.subjectId)).limit(1);
    if (!p) throw new AppError("NOT_FOUND");
    model = p;
  }
  return save(db, { subjectType: input.subjectType, subjectId: input.subjectId, verdict: input.verdict, note: input.note?.slice(0, 500) ?? null, modelId: model.modelId, modelVersion: model.modelVersion, userId: actor.userId, shopId: model.shopId }, actor.requestId);
}

/** Merchant feedback on an insight kind or an assistant answer (shop-scoped; the subject is a label, not a record id). */
export async function merchantFeedback(db: Db, ctx: MerchantContext, input: { subjectType: "insight" | "assistant"; subjectId: string; verdict: Verdict; note?: string }) {
  return save(db, { subjectType: input.subjectType, subjectId: `${ctx.shop.id}:${input.subjectId}`, verdict: input.verdict, note: input.note?.slice(0, 500) ?? null, modelId: input.subjectType === "insight" ? "insights" : "assistant-intent-rules", modelVersion: null, userId: ctx.userId, shopId: ctx.shop.id }, ctx.requestId);
}

/** Verdict counts per model version (evaluation input). */
export async function feedbackSummary(db: Db) {
  return db
    .select({ modelId: intelligenceFeedback.modelId, modelVersion: intelligenceFeedback.modelVersion, verdict: intelligenceFeedback.verdict, n: sql<number>`count(*)::int` })
    .from(intelligenceFeedback)
    .where(and(sql`${intelligenceFeedback.modelId} is not null`))
    .groupBy(intelligenceFeedback.modelId, intelligenceFeedback.modelVersion, intelligenceFeedback.verdict);
}
