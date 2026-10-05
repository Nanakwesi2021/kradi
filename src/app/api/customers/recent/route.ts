import { route } from "@/server/api/handler";
import { recentAccounts } from "@/server/domain/customers";

export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => ({ items: await recentAccounts(db, merchant) }));
