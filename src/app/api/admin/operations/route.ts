import { route } from "@/server/api/handler";
import { adminLookupOperation } from "@/server/domain/reconciliation";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Platform admin only. Idempotency investigation: ?shopId=&operationId= */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => {
  const sp = new URL(req.url).searchParams;
  const shopId = uuid.safeParse(sp.get("shopId"));
  const operationId = sp.get("operationId");
  if (!shopId.success || !operationId) throw new AppError("VALIDATION", { fields: { shopId: "required", operationId: "required" } });
  return adminLookupOperation(db, actor, shopId.data, operationId.slice(0, 100));
});
