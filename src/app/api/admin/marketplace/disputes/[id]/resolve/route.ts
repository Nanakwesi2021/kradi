import { z } from "zod";
import { route } from "@/server/api/handler";
import { assertAdminSession } from "@/server/admin/core";
import { resolveDispute } from "@/server/marketplace/disputes";

const resolveDisputeSchema = z
  .object({
    status: z.enum(["resolved", "rejected"]),
    resolutionAction: z.enum([
      "refund_full",
      "refund_partial",
      "replacement",
      "rejected",
      "mutual_agreement",
    ]),
    resolution: z.string().trim().min(5).max(2000),
    resolvedAmountMinor: z.number().int().min(0).optional(),
  })
  .strict();

export const POST = route(
  { auth: "admin", body: resolveDisputeSchema },
  ({ db, actor, params, body }) => {
    assertAdminSession(actor);
    return resolveDispute(db, actor, {
      disputeId: params.id!,
      status: body.status,
      resolutionAction: body.resolutionAction,
      resolution: body.resolution,
      resolvedAmountMinor: body.resolvedAmountMinor,
    });
  }
);
