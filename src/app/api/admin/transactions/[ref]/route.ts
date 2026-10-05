import { route } from "@/server/api/handler";
import { adminLookupReference } from "@/server/domain/reconciliation";
import { transactionDetail } from "@/server/admin/transactions";

/** By id (full detail) or by human reference (lookup with audit trail). */
export const GET = route({ auth: "admin" }, ({ db, actor, params }) => {
  const v = decodeURIComponent(params.ref ?? "");
  return /^[0-9a-f-]{36}$/.test(v) ? transactionDetail(db, actor, v) : adminLookupReference(db, actor, v);
});
