import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { endPromotion } from "@/server/commerce/catalog";

export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => endPromotion(db, merchant, idParam(params)));
