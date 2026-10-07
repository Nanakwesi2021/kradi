import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { sessionDetail } from "@/server/commerce/cash";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => sessionDetail(db, merchant, idParam(params)));
