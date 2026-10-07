import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { submitCount } from "@/server/commerce/inventory";

export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => submitCount(db, merchant, idParam(params)));
