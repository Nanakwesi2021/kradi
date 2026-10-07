import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { purchaseOrderDetail } from "@/server/commerce/procurement";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => purchaseOrderDetail(db, merchant, idParam(params)));
