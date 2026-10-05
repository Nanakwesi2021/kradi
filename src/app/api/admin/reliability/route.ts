import { route } from "@/server/api/handler";
import { reliabilityOverview } from "@/server/admin/reliability";

/** SLIs, queues, jobs, integrity and circuits in one read (Phase 16 §72). */
export const GET = route({ auth: "admin", permission: "health.view" }, ({ db, actor }) => reliabilityOverview(db, actor));
