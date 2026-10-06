import { route } from "@/server/api/handler";
import { listBatches } from "@/server/finance/settlement";

export const GET = route({ auth: "admin", permission: "finance.view" }, async ({ db }) => ({ items: await listBatches(db) }));
