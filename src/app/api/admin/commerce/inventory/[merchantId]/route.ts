import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { adminInventoryCheck } from "@/server/commerce/admin";

/** Read-only inventory checks for one organization (investigation). */
export const GET = route({ auth: "admin", permission: "commerce.view" }, ({ db, actor, params }) => adminInventoryCheck(db, actor, idParam(params, "merchantId")));
