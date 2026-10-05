import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { notificationOperations } from "@/server/admin/ops";

/** ?status=&channel=&template=&shopId=&from=&to=&cursor= (phone numbers masked). */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => notificationOperations(db, actor, sp(req)));
