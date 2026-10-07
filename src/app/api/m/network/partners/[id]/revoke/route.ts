import { route } from "@/server/api/handler";
import { uninstallPartner } from "@/server/network/partners";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Revoking an installation kills the partner's tokens and webhooks for this shop at once. */
export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return uninstallPartner(db, merchant, id.data);
});
