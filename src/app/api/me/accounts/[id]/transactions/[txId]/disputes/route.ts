import { route } from "@/server/api/handler";
import { openDispute } from "@/server/domain/portal";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const POST = route({ auth: "user", body: schemas.dispute }, ({ db, actor, params, body }) => {
  const id = uuid.safeParse(params.id);
  const txId = uuid.safeParse(params.txId);
  if (!id.success || !txId.success) throw new AppError("NOT_FOUND");
  return openDispute(db, actor, id.data, txId.data, body);
});
