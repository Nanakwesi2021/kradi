import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { saleReceipt } from "@/server/commerce/sales";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => saleReceipt(db, merchant, idParam(params)));
