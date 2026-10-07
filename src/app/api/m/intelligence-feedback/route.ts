import { z } from "zod";
import { route } from "@/server/api/handler";
import { merchantFeedback, VERDICTS } from "@/server/intelligence/feedback";

/** Merchant feedback on an insight or an assistant answer (shop-scoped, stored apart from any record). */
export const POST = route(
  { auth: "merchant", body: z.object({ subjectType: z.enum(["insight", "assistant"]), subjectId: z.string().min(1).max(60), verdict: z.enum(VERDICTS as unknown as [string, ...string[]]), note: z.string().trim().max(500).optional() }).strict() },
  ({ db, merchant, body }) => merchantFeedback(db, merchant, body as Parameters<typeof merchantFeedback>[2]),
);
