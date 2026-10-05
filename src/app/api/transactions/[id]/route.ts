import { route } from "@/server/api/handler";
import { requirePermission } from "@/server/auth/context";
import { getReceipt } from "@/server/domain/ledger";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Get one transaction with its receipt data (shop-scoped). */
export const GET = route({ auth: "merchant" }, async ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  await requirePermission(db, merchant, "customer.read");
  return getReceipt(db, merchant, id.data);
});
