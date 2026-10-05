import { route } from "@/server/api/handler";
import { platformHealth } from "@/server/admin/health";
import { evaluateAlerts } from "@/server/domain/operations";

export const GET = route({ auth: "admin" }, async ({ db, actor }) => ({ ...(await platformHealth(db, actor)), alerts: await evaluateAlerts(db, actor) }));
