import { route } from "@/server/api/handler";
import { getMyPreferences, updateMyPreferences } from "@/server/domain/portal";
import { schemas } from "@/lib/validation";

/** The signed-in customer's own message preferences. No id in the URL: there is nothing to enumerate. */
export const GET = route({ auth: "user" }, ({ db, actor }) => getMyPreferences(db, actor));
export const PATCH = route({ auth: "user", body: schemas.preferences }, ({ db, actor, body }) => updateMyPreferences(db, actor, body));
