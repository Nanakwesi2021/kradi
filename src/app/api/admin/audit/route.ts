import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { searchAudit } from "@/server/admin/ops";

/** Read-only audit search: ?actorUserId=&actorPhone=&shopId=&entityId=&action=&role=&requestId=&from=&to=&cursor= */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => searchAudit(db, actor, sp(req)));
