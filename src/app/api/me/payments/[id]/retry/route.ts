import { route } from "@/server/api/handler";
import { retryPayment } from "@/server/domain/payments";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** New attempt on a failed/expired/cancelled payment (same payment: the ledger can post only once). */
export const POST = route({ auth: "user" }, ({ db, actor, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return retryPayment(db, actor, id.data);
});
