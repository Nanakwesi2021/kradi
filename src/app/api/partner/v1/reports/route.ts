import { route } from "@/server/api/handler";
import { partnerFromRequest, partnerReport } from "@/server/network/partners";

export const GET = route({ auth: "none" }, async ({ db, req, requestId }) => partnerReport(db, await partnerFromRequest(db, req, "report:read", requestId), requestId));
