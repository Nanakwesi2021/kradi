import { route } from "@/server/api/handler";
import { churnOverview } from "@/server/intelligence/churn";

export const GET = route({ auth: "admin", permission: "intelligence.view" }, ({ db, actor }) => churnOverview(db, actor));
