import { route } from "@/server/api/handler";
import { revenueForecast } from "@/server/intelligence/operations";

export const GET = route({ auth: "admin", permission: "intelligence.view" }, ({ db, actor }) => revenueForecast(db, actor));
