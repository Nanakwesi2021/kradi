import { financial, route } from "@/server/api/handler";
import { recordPayment } from "@/server/domain/ledger";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Record a cash payment. Idempotent on body.operationId. Overpayment is refused (D-11). */
export const POST = route({ auth: "merchant", body: schemas.payment }, async ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return financial(await recordPayment(db, merchant, id.data, body));
});
