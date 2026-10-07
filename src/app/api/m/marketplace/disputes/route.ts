import { z } from "zod";
import { route } from "@/server/api/handler";
import { openDispute } from "@/server/marketplace/disputes";

const openDisputeSchema = z
  .object({
    orderId: z.string().uuid(),
    reason: z.enum([
      "damaged_goods",
      "missing_items",
      "wrong_items",
      "late_delivery",
      "service_unperformed",
      "billing_discrepancy",
      "other",
    ]),
    claimAmountMinor: z.number().int().min(0),
    body: z.string().trim().min(5).max(3000),
    attachments: z.array(z.string().url()).optional(),
  })
  .strict();

export const POST = route(
  { auth: "merchant", body: openDisputeSchema },
  ({ db, merchant, body }) => openDispute(db, merchant, body)
);
