import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { merchants, pilotFeedback, shops, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission } from "./core";

export const FEEDBACK_CATEGORIES = [
  "onboarding",
  "credit",
  "payment",
  "balance_trust",
  "offline",
  "qr",
  "general",
] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const feedbackSubmissionSchema = z.object({
  category: z.enum(FEEDBACK_CATEGORIES),
  satisfactionScore: z.number().int().min(1).max(5).optional(),
  easeRating: z.number().int().min(1).max(5).optional(),
  balanceTrustScore: z.number().int().min(1).max(5).optional(),
  painPoint: z.string().trim().max(1000).optional(),
  suggestedImprovement: z.string().trim().max(1000).optional(),
  diagnosticMetadata: z
    .object({
      appVersion: z.string().max(32).optional(),
      platform: z.string().max(32).optional(),
      networkStatus: z.string().max(32).optional(),
      lastSyncTime: z.string().max(64).optional(),
    })
    .optional(),
});

export type FeedbackSubmission = z.infer<typeof feedbackSubmissionSchema>;

/**
 * Merchant submits pilot feedback (§22) with safe diagnostic metadata (§18).
 * Enforces privacy: never captures passwords, OTPs, or financial secrets.
 */
export async function submitPilotFeedback(
  db: Db,
  actor: Actor,
  input: FeedbackSubmission,
  shopContext?: { merchantId?: string | null; shopId?: string | null },
) {
  const parsed = feedbackSubmissionSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError("VALIDATION", { fields: parsed.error.flatten().fieldErrors });
  }

  const [row] = await db
    .insert(pilotFeedback)
    .values({
      merchantId: shopContext?.merchantId ?? null,
      shopId: shopContext?.shopId ?? null,
      submittedBy: actor.userId,
      category: parsed.data.category,
      satisfactionScore: parsed.data.satisfactionScore ?? null,
      easeRating: parsed.data.easeRating ?? null,
      balanceTrustScore: parsed.data.balanceTrustScore ?? null,
      painPoint: parsed.data.painPoint ?? null,
      suggestedImprovement: parsed.data.suggestedImprovement ?? null,
      diagnosticMetadata: parsed.data.diagnosticMetadata ?? null,
      status: "new",
    })
    .returning();

  return row!;
}

export async function listPilotFeedback(db: Db, actor: Actor, filter?: { category?: string; status?: string }) {
  requireAdminPermission(actor, "support.view");

  const rows = await db
    .select({
      id: pilotFeedback.id,
      category: pilotFeedback.category,
      satisfactionScore: pilotFeedback.satisfactionScore,
      easeRating: pilotFeedback.easeRating,
      balanceTrustScore: pilotFeedback.balanceTrustScore,
      painPoint: pilotFeedback.painPoint,
      suggestedImprovement: pilotFeedback.suggestedImprovement,
      diagnosticMetadata: pilotFeedback.diagnosticMetadata,
      status: pilotFeedback.status,
      createdAt: pilotFeedback.createdAt,
      shopName: shops.name,
      merchantBusinessName: merchants.businessName,
      submitterPhone: users.phone,
    })
    .from(pilotFeedback)
    .leftJoin(shops, eq(shops.id, pilotFeedback.shopId))
    .leftJoin(merchants, eq(merchants.id, pilotFeedback.merchantId))
    .leftJoin(users, eq(users.id, pilotFeedback.submittedBy))
    .where(
      and(
        filter?.category ? eq(pilotFeedback.category, filter.category) : undefined,
        filter?.status ? eq(pilotFeedback.status, filter.status) : undefined,
      ),
    )
    .orderBy(desc(pilotFeedback.createdAt));

  return rows;
}

export async function updateFeedbackStatus(
  db: Db,
  actor: Actor,
  id: string,
  input: { status: "new" | "reviewed" | "triaged" | "actioned"; note?: string },
) {
  const admin = await authorizeAdmin(db, actor, "support.manage");
  const [existing] = await db.select().from(pilotFeedback).where(eq(pilotFeedback.id, id)).limit(1);
  if (!existing) throw new AppError("NOT_FOUND");

  const [updated] = await db
    .update(pilotFeedback)
    .set({ status: input.status })
    .where(eq(pilotFeedback.id, id))
    .returning();

  await adminAudit(db, admin, {
    action: "admin.feedback_status_updated",
    permission: "support.manage",
    entityType: "pilot_feedback",
    entityId: id,
    metadata: { from: existing.status, to: input.status, note: input.note },
  });

  return updated!;
}
