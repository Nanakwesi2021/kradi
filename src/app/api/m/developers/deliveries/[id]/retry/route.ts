import { z } from "zod";
import { route } from "@/server/api/handler";
import { merchantRetryDelivery } from "@/server/webhooks/manage";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Owner: retry a dead delivery, or replay a delivered one (same event id; receivers de-duplicate). */
export const POST = route({ auth: "merchant", body: z.object({ mode: z.enum(["retry", "replay"]).default("retry") }).strict() }, ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return merchantRetryDelivery(db, merchant, id.data, body.mode);
});
