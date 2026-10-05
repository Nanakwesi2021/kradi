import { route } from "@/server/api/handler";
import { getAccount, updateCreditLimit } from "@/server/domain/customers";
import { schemas, uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";
import { minor } from "@/lib/money";

/** Get credit limit and available credit. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  const a = await getAccount(db, merchant, id.data);
  return {
    creditLimitMinor: a.creditLimitMinor,
    balanceMinor: a.balanceMinor,
    availableMinor: a.creditLimitMinor === null ? null : Math.max(0, minor.sub(a.creditLimitMinor, a.balanceMinor)),
    currency: "MAD",
  };
});

/** Change the limit (owner/manager). Audited; never changes the balance. */
export const PATCH = route({ auth: "merchant", body: schemas.limit }, ({ db, merchant, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return updateCreditLimit(db, merchant, id.data, body.creditLimitMinor);
});
