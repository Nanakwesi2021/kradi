import { route } from "@/server/api/handler";
import { commerceOverview } from "@/server/commerce/admin";

export const GET = route({ auth: "admin", permission: "commerce.view" }, ({ db, actor }) => commerceOverview(db, actor));
