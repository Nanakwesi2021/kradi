import { route } from "@/server/api/handler";
import { listSettings } from "@/server/admin/settings";

export const GET = route({ auth: "admin" }, ({ db, actor }) => listSettings(db, actor));
