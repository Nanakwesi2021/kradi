import { z } from "zod";
import { route } from "@/server/api/handler";
import { adminFeedback, VERDICTS } from "@/server/intelligence/feedback";

export const POST = route(
  { auth: "admin", body: z.object({ subjectType: z.enum(["prediction", "reconciliation_suggestion"]), subjectId: z.string().min(1).max(120), verdict: z.enum(VERDICTS as unknown as [string, ...string[]]), note: z.string().trim().max(500).optional() }).strict() },
  ({ db, actor, body }) => adminFeedback(db, actor, body as Parameters<typeof adminFeedback>[2]),
);
