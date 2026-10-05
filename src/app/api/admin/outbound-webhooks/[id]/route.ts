import { z } from "zod";
import { route } from "@/server/api/handler";
import { adminRetryDelivery } from "@/server/admin/reliability";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Retry a dead delivery or replay one (audited). Never re-emits a domain event, never touches the ledger. */
export const POST = route({ auth: "admin", permission: "notification.retry", body: z.object({ mode: z.enum(["retry", "replay"]) }).strict() }, ({ db, actor, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return adminRetryDelivery(db, actor, id.data, body.mode);
});
