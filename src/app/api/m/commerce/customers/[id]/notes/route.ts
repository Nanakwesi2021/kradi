import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { addNote } from "@/server/commerce/crm";

export const POST = route(
  { auth: "merchant", body: z.object({ category: z.enum(["preference", "service", "delivery", "general"]), body: z.string().trim().min(1).max(500), visibility: z.enum(["staff", "managers"]).optional() }).strict() },
  ({ db, merchant, params, body }) => addNote(db, merchant, idParam(params), body),
);
