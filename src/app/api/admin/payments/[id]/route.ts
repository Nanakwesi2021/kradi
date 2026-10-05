import { route } from "@/server/api/handler";
import { adminPaymentDetail } from "@/server/domain/operations";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Admin: one payment with attempts, state history, webhooks and refunds (full trace). */
export const GET = route({ auth: "admin" }, ({ db, actor, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return adminPaymentDetail(db, actor, id.data);
});
