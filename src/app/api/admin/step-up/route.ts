import { z } from "zod";
import { route } from "@/server/api/handler";
import { verifyStepUp } from "@/server/auth/service";

/** Proves phone possession again; high-risk admin actions need this within 10 minutes. */
export const POST = route({ auth: "admin", body: z.object({ code: z.string().regex(/^\d{6}$/) }).strict() }, ({ db, actor, body }) => verifyStepUp(db, actor, body.code));
