import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { securityEvents } from "@/server/admin/ops";

export const GET = route({ auth: "admin" }, ({ db, actor, req }) => securityEvents(db, actor, sp(req)));
