import { route } from "@/server/api/handler";
import { myInventoryReconciliation } from "@/server/commerce/inventory";

/** Read-only checks (negative stock, mismatches, missing references, duplicates, transfer and count mismatches). */
export const GET = route({ auth: "merchant" }, ({ db, merchant }) => myInventoryReconciliation(db, merchant));
