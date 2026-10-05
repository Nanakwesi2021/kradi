import { z } from "zod";
import { route } from "@/server/api/handler";
import { orgContext } from "@/server/org/scope";
import { createRegion } from "@/server/org/shops";

export const POST = route({ auth: "user", body: z.object({ name: z.string().trim().min(1).max(80) }).strict() }, async ({ db, actor, params, body }) => createRegion(db, await orgContext(db, actor, params.orgId), body.name));
