import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { setAutomationStatus } from "@/server/commerce/automation";

export const PATCH = route({ auth: "merchant", body: z.object({ status: z.enum(["active", "paused", "disabled"]) }).strict() }, ({ db, merchant, params, body }) => setAutomationStatus(db, merchant, idParam(params), body.status));
