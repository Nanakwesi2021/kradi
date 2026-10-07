import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { getSale } from "@/server/commerce/sales";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => getSale(db, merchant, idParam(params)));
