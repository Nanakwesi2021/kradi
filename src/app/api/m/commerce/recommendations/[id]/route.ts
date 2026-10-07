import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { acceptSuggestion } from "@/server/commerce/recommendations";

/** Turns one suggestion into a task for procurement (no order, no payment). */
export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => acceptSuggestion(db, merchant, idParam(params)));
