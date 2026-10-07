import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { reorderSuggestions } from "@/server/commerce/recommendations";

/** Reorder estimates (labelled, explained). Never an order. */
export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => reorderSuggestions(db, merchant, { windowDays: query(req).days ? Number(query(req).days) : undefined }));
