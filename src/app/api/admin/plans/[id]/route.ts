import { route } from "@/server/api/handler";
import { planInput, upsertPlan } from "@/server/admin/billing";

export const PUT = route({ auth: "admin", body: planInput }, ({ db, actor, params, body }) => upsertPlan(db, actor, params.id ?? "", body));
