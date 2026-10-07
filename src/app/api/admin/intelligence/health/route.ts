import { route } from "@/server/api/handler";
import { healthOverview } from "@/server/intelligence/health";

/** Merchant health (operational, admin-only; not a credit or eligibility score). */
export const GET = route({ auth: "admin", permission: "intelligence.view" }, ({ db, actor }) => healthOverview(db, actor));
