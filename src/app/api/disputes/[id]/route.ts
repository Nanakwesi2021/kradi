import { route } from "@/server/api/handler";
import { updateDisputeStatus } from "@/server/domain/portal";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Move a dispute along its workflow (owner/manager). Never changes money. */
export const PATCH = route({ auth: "merchant", body: schemas.disputeStatus }, ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return updateDisputeStatus(db, merchant, id.data, body);
});
