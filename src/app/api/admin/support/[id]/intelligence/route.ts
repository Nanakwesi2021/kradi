import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { supportCaseIntelligence } from "@/server/intelligence/operations";

/** Case summary, suggestions, related records and incidents (§19–§20). Suggestions only. */
export const GET = route({ auth: "admin", permission: "support.view" }, ({ db, actor, params }) => {
  if (!params.id || !/^[0-9a-f-]{36}$/.test(params.id)) throw new AppError("NOT_FOUND");
  return supportCaseIntelligence(db, actor, params.id);
});
