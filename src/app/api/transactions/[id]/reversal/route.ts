import { financial, route } from "@/server/api/handler";
import { reverseTransaction } from "@/server/domain/ledger";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Reverse a credit or payment (owner/manager). Idempotent on body.operationId. */
export const POST = route({ auth: "merchant", body: schemas.reversal }, async ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return financial(await reverseTransaction(db, merchant, id.data, body));
});
