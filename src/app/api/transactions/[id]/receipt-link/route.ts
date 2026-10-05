import { route } from "@/server/api/handler";
import { createReceiptLink } from "@/server/domain/receipts";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Shareable receipt link (7 days, revocable). Shop-scoped: another shop's id answers NOT_FOUND. */
export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return createReceiptLink(db, merchant, id.data);
});
