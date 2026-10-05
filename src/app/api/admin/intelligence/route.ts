import { route } from "@/server/api/handler";
import { intelligenceCenter } from "@/server/intelligence/center";

export const GET = route({ auth: "admin", permission: "intelligence.view" }, ({ db, actor }) => intelligenceCenter(db, actor));
