import { route, financial } from "@/server/api/handler";
import { recordPayment } from "@/server/domain/ledger";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/**
 * Record a payment against an account of the key's shop (`payments:write`).
 * The same ledger path as the app: idempotency key mandatory, a replay
 * returns the original transaction (status "replayed"), never a second one.
 */
export const POST = route({ auth: "merchant", apiScope: "payments:write", body: schemas.payment }, async ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return financial(await recordPayment(db, merchant, id.data, body));
});
