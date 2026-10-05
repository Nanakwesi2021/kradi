import { route } from "@/server/api/handler";
import { globalSearch } from "@/server/admin/search";

export const GET = route({ auth: "admin" }, ({ db, actor, req }) => globalSearch(db, actor, new URL(req.url).searchParams.get("q") ?? ""));
