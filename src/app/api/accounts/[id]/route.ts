import { route } from "@/server/api/handler";
import { getAccount, updateCustomer } from "@/server/domain/customers";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return getAccount(db, merchant, id.data);
});

/** Name, note, restrict/reactivate (owner/manager). Never the balance or the limit (see /limit). */
export const PATCH = route({ auth: "merchant", body: schemas.updateCustomer }, ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return updateCustomer(db, merchant, id.data, body);
});
