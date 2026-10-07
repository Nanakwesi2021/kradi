import { route } from "@/server/api/handler";
import { networkMetrics } from "@/server/network/analytics";
import { partnersOverview } from "@/server/network/partners";

export const GET = route({ auth: "admin", permission: "network.view" }, async ({ db, actor }) => ({ metrics: await networkMetrics(db, actor), partners: await partnersOverview(db, actor) }));
