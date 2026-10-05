import { route } from "@/server/api/handler";
import { refundPayment } from "@/server/domain/payments";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Owner only: refund through the provider, then a linked ledger correction (§21). */
export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return refundPayment(db, merchant, id.data);
});
