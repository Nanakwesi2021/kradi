import { route } from "@/server/api/handler";
import { getMyPayment } from "@/server/domain/payments";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Status of one of the customer's own payments, verified with the provider when still open. */
export const GET = route({ auth: "user" }, ({ db, actor, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return getMyPayment(db, actor, id.data);
});
