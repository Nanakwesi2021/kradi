import { route } from "@/server/api/handler";
import { dashboard } from "@/server/reporting";

export const GET = route({ auth: "admin" }, ({ db, actor }) => dashboard(db, actor));
