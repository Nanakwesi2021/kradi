import { route } from "@/server/api/handler";
import { listMyAccounts } from "@/server/domain/portal";

export const GET = route({ auth: "user" }, async ({ db, actor }) => ({ items: await listMyAccounts(db, actor) }));
