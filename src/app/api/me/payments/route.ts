import { route } from "@/server/api/handler";
import { initiatePayment, listMyPayments } from "@/server/domain/payments";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/**
 * Customer online payment (Phase 5 §23). Starting a payment never changes
 * the balance: the ledger is updated only after the provider confirms it.
 * Without a configured provider: PAYMENT_UNAVAILABLE (no fake success).
 */
export const POST = route({ auth: "user", body: schemas.initiatePayment }, ({ db, actor, body }) => initiatePayment(db, actor, body));

export const GET = route({ auth: "user" }, ({ db, actor, req }) => {
  const id = uuid.safeParse(new URL(req.url).searchParams.get("account"));
  if (!id.success) throw new AppError("NOT_FOUND");
  return listMyPayments(db, actor, id.data);
});
