import { route } from "@/server/api/handler";
import { revokeReceiptLink } from "@/server/domain/receipts";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const DELETE = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return revokeReceiptLink(db, merchant, id.data);
});
