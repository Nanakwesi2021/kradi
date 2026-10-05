import { route } from "@/server/api/handler";
import { evaluateAlerts, operationalMetrics } from "@/server/domain/operations";

/** Admin: operational metrics (§58) and active alerts (§59). */
export const GET = route({ auth: "admin" }, async ({ db, actor }) => ({
  metrics: await operationalMetrics(db, actor),
  alerts: await evaluateAlerts(db, actor),
}));
