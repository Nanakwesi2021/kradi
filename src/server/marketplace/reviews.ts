import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  marketplaceOrders,
  marketplaceProviders,
  marketplaceReviews,
} from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import type { MerchantContext } from "../auth/context";

export interface SubmitReviewInput {
  orderId: string;
  rating: number; // 1 to 5
  title?: string | null;
  body?: string | null;
}

export async function submitReview(
  db: Db,
  ctx: MerchantContext,
  input: SubmitReviewInput
) {
  if (input.rating < 1 || input.rating > 5) {
    throw new AppError("VALIDATION", { reason: "Rating must be between 1 and 5" });
  }

  // Verify that the order exists, belongs to the calling merchant, and is COMPLETED
  const [order] = await db
    .select()
    .from(marketplaceOrders)
    .where(
      and(
        eq(marketplaceOrders.id, input.orderId),
        eq(marketplaceOrders.merchantId, ctx.shop.merchantId)
      )
    )
    .limit(1);

  if (!order) {
    throw new AppError("NOT_FOUND", { reason: "Eligible completed order not found" });
  }

  if (order.status !== "completed") {
    throw new AppError("INVALID_STATE", { reason: "Only completed orders may be reviewed" });
  }

  try {
    return await db.transaction(async (tx) => {
      const [review] = await tx
        .insert(marketplaceReviews)
        .values({
          orderId: order.id,
          providerId: order.providerId,
          shopId: order.shopId,
          authorUserId: ctx.userId,
          rating: input.rating,
          title: input.title ?? null,
          body: input.body ?? null,
          status: "published",
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .returning();

      // Recalculate provider average rating & review count atomically
      // ratingAvg is integer stored as e.g. 450 for 4.50 stars
      const [stats] = await tx
        .select({
          avg: sql<number>`coalesce(round(avg(${marketplaceReviews.rating}) * 100)::integer, ${input.rating * 100})`,
          count: sql<number>`count(*)::integer`,
        })
        .from(marketplaceReviews)
        .where(
          and(
            eq(marketplaceReviews.providerId, order.providerId),
            eq(marketplaceReviews.status, "published")
          )
        );

      await tx
        .update(marketplaceProviders)
        .set({
          ratingAvg: stats?.avg ?? input.rating * 100,
          ratingCount: stats?.count ?? 1,
          updatedAt: new Date(),
        })
        .where(eq(marketplaceProviders.id, order.providerId));

      if (!review) {
        throw new AppError("INTERNAL", { reason: "Failed to create review" });
      }

      return review;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError("CONFLICT", { reason: "A review has already been submitted for this order" });
    }
    throw err;
  }
}

export async function replyToReview(
  db: Db,
  ctx: MerchantContext,
  reviewId: string,
  replyText: string
) {
  const [review] = await db
    .select()
    .from(marketplaceReviews)
    .where(eq(marketplaceReviews.id, reviewId))
    .limit(1);

  if (!review) {
    throw new AppError("NOT_FOUND", { reason: "Review not found" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, review.providerId))
    .limit(1);

  if (!provider || provider.merchantId !== ctx.shop.merchantId) {
    throw new AppError("FORBIDDEN", { reason: "Only the reviewed provider can reply" });
  }

  const [updated] = await db
    .update(marketplaceReviews)
    .set({
      providerReply: replyText,
      repliedAt: new Date(),
      repliedBy: ctx.userId,
      updatedAt: new Date(),
    })
    .where(eq(marketplaceReviews.id, review.id))
    .returning();

  if (!updated) {
    throw new AppError("INTERNAL", { reason: "Failed to update review reply" });
  }

  return updated;
}

export async function listReviewsForProvider(
  db: Db,
  providerId: string,
  limit = 20,
  offset = 0
) {
  return await db
    .select({
      id: marketplaceReviews.id,
      rating: marketplaceReviews.rating,
      title: marketplaceReviews.title,
      body: marketplaceReviews.body,
      providerReply: marketplaceReviews.providerReply,
      repliedAt: marketplaceReviews.repliedAt,
      createdAt: marketplaceReviews.createdAt,
    })
    .from(marketplaceReviews)
    .where(
      and(
        eq(marketplaceReviews.providerId, providerId),
        eq(marketplaceReviews.status, "published")
      )
    )
    .orderBy(desc(marketplaceReviews.createdAt))
    .limit(limit)
    .offset(offset);
}
