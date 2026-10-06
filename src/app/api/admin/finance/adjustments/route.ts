import { z } from "zod";
import { route } from "@/server/api/handler";
import { requestAdjustment } from "@/server/finance/settlement";
import { AppError } from "@/server/errors";

/** Manual settlement adjustment: explained, evidenced, idempotent, four-eyes above the threshold. */
export const POST = route(
  {
    auth: "admin",
    permission: "finance.reconcile",
    // amountMinor is signed; the admin screen sends a positive amount and a direction instead.
    body: z.object({ batchReference: z.string().max(40), merchantId: z.string().uuid(), amountMinor: z.number().int(), direction: z.enum(["increase", "decrease"]).optional(), reason: z.string().trim().min(10).max(500), evidence: z.string().trim().max(1000).optional(), idempotencyKey: z.string().min(8).max(100), confirm: z.literal(true).optional() }).strict(),
  },
  ({ db, actor, body: b }) => {
    // With a direction the amount must be positive (the screen sends -1 for an unreadable amount).
    if (b.direction && b.amountMinor <= 0) throw new AppError("VALIDATION", { fields: { amountMinor: "positive" } });
    return requestAdjustment(db, actor, {
      batchReference: b.batchReference,
      merchantId: b.merchantId,
      amountMinor: b.direction === "decrease" ? -b.amountMinor : b.amountMinor,
      reason: b.reason,
      ...(b.evidence ? { evidence: b.evidence } : {}),
      idempotencyKey: b.idempotencyKey,
    });
  },
);
