import { route } from "@/server/api/handler";
import { serviceStatus } from "@/server/admin/incidents";

/** Public service status (§72): service names and states only, from declared incidents. */
export const GET = route({ auth: "none" }, async ({ db }) => ({ services: await serviceStatus(db) }));
