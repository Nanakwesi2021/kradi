import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { listSyncOperations } from "@/server/admin/sync";

/** Offline operations received from devices: ?status=&shopId=&merchantId=&deviceId=&kind=&operationId=&cursor= */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => listSyncOperations(db, actor, sp(req)));
