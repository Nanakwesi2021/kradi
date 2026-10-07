import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { customer360 } from "@/server/commerce/crm";

/** Customer 360 for this shop, sections filtered by role. */
export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => customer360(db, merchant, idParam(params)));
