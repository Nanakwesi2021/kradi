import "server-only";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  marketplaceDisputes,
  marketplaceDisputeEvents,
  marketplaceOrders,
  type DisputeStatus,
} from "../db/schema";
import { AppError } from "../errors";
import { newReference } from "../secret";
import type { MerchantContext } from "../auth/context";
import type { AdminActor } from "../admin/core";

export const DISPUTE_TRANSITIONS: Record<
  DisputeStatus,
  readonly DisputeStatus[]
> = {
  open: ["under_review", "rejected", "closed"],
  under_review: ["waiting_for_information", "resolved", "rejected", "closed"],
  waiting_for_information: ["under_review", "resolved", "rejected", "closed"],
  resolved: ["closed"],
  rejected: ["closed"],
  closed: [],
};

export interface OpenDisputeInput {
  orderId: string;
  reason:
    | "damaged_goods"
    | "missing_items"
    | "wrong_items"
    | "late_delivery"
    | "service_unperformed"
    | "billing_discrepancy"
    | "other";
  claimAmountMinor: number;
  body: string;
  attachments?: string[];
}

export async function openDispute(
  db: Db,
  ctx: MerchantContext,
  input: OpenDisputeInput
) {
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
    throw new AppError("NOT_FOUND", { reason: "Marketplace order not found for current merchant" });
  }

  const [existing] = await db
    .select()
    .from(marketplaceDisputes)
    .where(
      and(
        eq(marketplaceDisputes.orderId, order.id),
        eq(marketplaceDisputes.status, "open")
      )
    )
    .limit(1);

  if (existing) {
    throw new AppError("CONFLICT", { reason: "An open dispute already exists for this order" });
  }

  const reference = newReference("MP-DSP");

  return await db.transaction(async (tx) => {
    const [dispute] = await tx
      .insert(marketplaceDisputes)
      .values({
        reference,
        orderId: order.id,
        shopId: order.shopId,
        providerId: order.providerId,
        openedBy: ctx.userId,
        reason: input.reason,
        claimAmountMinor: input.claimAmountMinor,
        status: "open",
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    if (!dispute) {
      throw new AppError("INTERNAL", { reason: "Failed to open dispute" });
    }

    await tx.insert(marketplaceDisputeEvents).values({
      disputeId: dispute.id,
      actorUserId: ctx.userId,
      kind: "opened",
      body: input.body,
      attachments: input.attachments ?? [],
      createdAt: new Date(),
    });

    await tx
      .update(marketplaceOrders)
      .set({ status: "disputed", updatedAt: new Date() })
      .where(eq(marketplaceOrders.id, order.id));

    return dispute;
  });
}

export async function addDisputeEvent(
  db: Db,
  disputeId: string,
  actorUserId: string,
  kind: string,
  body: string,
  attachments?: string[]
) {
  const [dispute] = await db
    .select()
    .from(marketplaceDisputes)
    .where(eq(marketplaceDisputes.id, disputeId))
    .limit(1);

  if (!dispute) {
    throw new AppError("NOT_FOUND", { reason: "Dispute not found" });
  }

  if (dispute.status === "closed") {
    throw new AppError("INVALID_STATE", { reason: "Cannot add events to a closed dispute" });
  }

  const [event] = await db
    .insert(marketplaceDisputeEvents)
    .values({
      disputeId: dispute.id,
      actorUserId,
      kind,
      body,
      attachments: attachments ?? [],
      createdAt: new Date(),
    })
    .returning();

  return event;
}

export interface ResolveDisputeInput {
  disputeId: string;
  status: "resolved" | "rejected";
  resolutionAction: "refund_full" | "refund_partial" | "replacement" | "rejected" | "mutual_agreement";
  resolution: string;
  resolvedAmountMinor?: number;
}

export async function resolveDispute(
  db: Db,
  adminCtx: AdminActor,
  input: ResolveDisputeInput
) {
  const [dispute] = await db
    .select()
    .from(marketplaceDisputes)
    .where(eq(marketplaceDisputes.id, input.disputeId))
    .limit(1);

  if (!dispute) {
    throw new AppError("NOT_FOUND", { reason: "Dispute not found" });
  }

  const now = new Date();

  return await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(marketplaceDisputes)
      .set({
        status: input.status,
        resolution: input.resolution,
        resolutionAction: input.resolutionAction,
        resolvedAmountMinor: input.resolvedAmountMinor ?? null,
        assignedAdminId: adminCtx.userId,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(eq(marketplaceDisputes.id, dispute.id))
      .returning();

    await tx.insert(marketplaceDisputeEvents).values({
      disputeId: dispute.id,
      actorUserId: adminCtx.userId,
      kind: `decision_${input.status}`,
      body: `Resolution: ${input.resolutionAction} - ${input.resolution}`,
      createdAt: now,
    });

    if (!updated) {
      throw new AppError("INTERNAL", { reason: "Failed to resolve dispute" });
    }

    return updated;
  });
}
