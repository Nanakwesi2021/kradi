import { route } from "@/server/api/handler";
import { listCategories } from "@/server/marketplace/catalog";

export const GET = route({ auth: "none" }, ({ db }) => listCategories(db));
