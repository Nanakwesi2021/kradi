import { route } from "@/server/api/handler";
import { idParam, query } from "@/server/api/params";
import { movementHistory } from "@/server/commerce/inventory";

/** Movement history of one product at one of this shop's locations. */
export const GET = route({ auth: "merchant" }, ({ db, merchant, params, req }) => movementHistory(db, merchant, idParam(params), { locationId: query(req).locationId }));
