import { route } from "@/server/api/handler";
import { partnerFromRequest, partnerShop } from "@/server/network/partners";

export const GET = route({ auth: "none" }, async ({ db, req, requestId }) => partnerShop(db, await partnerFromRequest(db, req, "shop:read", requestId), requestId));
