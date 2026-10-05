import { route } from "@/server/api/handler";
import { aiUsageOverview } from "@/server/intelligence/ai/usage";

export const GET = route({ auth: "admin", permission: "ai.view" }, ({ db, actor }) => aiUsageOverview(db, actor));
