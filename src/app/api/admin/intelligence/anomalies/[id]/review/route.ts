import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { reviewAnomaly } from "@/server/intelligence/anomalies";

const body = z.object({ outcome: z.enum(["confirmed", "dismissed", "false_positive", "escalated", "resolved"]), reason: z.string().min(5).max(1000) }).strict();

/** Human review of an anomaly (§13, §56). Changes the review record only. */
export const POST = route({ auth: "admin", body }, ({ db, actor, params, body }) => {
  if (!params.id || !/^[0-9a-f-]{36}$/.test(params.id)) throw new AppError("NOT_FOUND");
  return reviewAnomaly(db, actor, params.id, { outcome: body.outcome, note: body.reason });
});
