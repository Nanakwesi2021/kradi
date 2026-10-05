import { financial, route } from "@/server/api/handler";
import { postCredit } from "@/server/domain/ledger";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Create credit. Idempotent on body.operationId. */
export const POST = route({ auth: "merchant", body: schemas.credit }, async ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return financial(await postCredit(db, merchant, id.data, body));
});
