import { z } from "zod";
import { route } from "@/server/api/handler";
import { submitReview } from "@/server/marketplace/reviews";

const createReviewSchema = z
  .object({
    orderId: z.string().uuid(),
    rating: z.number().int().min(1).max(5),
    title: z.string().trim().max(120).optional().nullable(),
    body: z.string().trim().max(2000).optional().nullable(),
  })
  .strict();

export const POST = route(
  { auth: "merchant", body: createReviewSchema },
  ({ db, merchant, body }) => submitReview(db, merchant, body)
);
