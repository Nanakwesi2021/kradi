import { z } from "zod";
import { route } from "@/server/api/handler";
import { setWebhookStatus } from "@/server/webhooks/manage";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const PATCH = route({ auth: "merchant", body: z.object({ status: z.enum(["active", "disabled"]) }).strict() }, ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return setWebhookStatus(db, merchant, id.data, body.status);
});
