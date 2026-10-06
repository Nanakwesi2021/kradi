import { z } from "zod";
import { route } from "@/server/api/handler";
import { decideWaiver } from "@/server/finance/exceptions";
import { decideAdjustment } from "@/server/finance/settlement";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Four-eyes decision (finance.approve + step-up; never one's own request). */
export const POST = route(
  { auth: "admin", permission: "finance.approve", body: z.object({ kind: z.enum(["reconciliation_waiver", "settlement_adjustment"]), decision: z.enum(["approve", "reject"]), note: z.string().trim().min(3).max(500), confirm: z.literal(true).optional() }).strict() },
  ({ db, actor, params, body }) => {
    const id = uuid.safeParse(params.id);
    if (!id.success) throw new AppError("NOT_FOUND");
    return body.kind === "reconciliation_waiver" ? decideWaiver(db, actor, id.data, body.decision, body.note) : decideAdjustment(db, actor, id.data, body.decision, body.note);
  },
);
