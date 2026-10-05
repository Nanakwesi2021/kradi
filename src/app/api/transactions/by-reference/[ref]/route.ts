import { route } from "@/server/api/handler";
import { requirePermission } from "@/server/auth/context";
import { findByReference } from "@/server/domain/ledger";

/** Look up a transaction by its human reference, inside the caller's shop only. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant, params }) => {
  await requirePermission(db, merchant, "customer.read");
  return findByReference(db, merchant, decodeURIComponent(params.ref ?? ""));
});
