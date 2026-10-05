import { route } from "@/server/api/handler";
import { createIncident, incidentCreate, listIncidents } from "@/server/admin/incidents";

export const GET = route({ auth: "admin" }, async ({ db, actor, req }) => ({ items: await listIncidents(db, actor, { open: new URL(req.url).searchParams.get("open") === "1" }) }));
export const POST = route({ auth: "admin", body: incidentCreate }, ({ db, actor, body }) => createIncident(db, actor, body));
