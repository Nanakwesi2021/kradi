import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { runReport } from "@/server/reporting";

/** ?from=&to=&merchantId=&shopId=&type=&paymentMethod=&channel=&locale=&asOf= */
export const GET = route({ auth: "admin" }, ({ db, actor, params, req }) => runReport(db, actor, params.kind ?? "", sp(req)));
