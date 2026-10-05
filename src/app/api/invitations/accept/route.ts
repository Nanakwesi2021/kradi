import { z } from "zod";
import { route } from "@/server/api/handler";
import { acceptInvitation } from "@/server/org/members";

export const POST = route({ auth: "user", body: z.object({ token: z.string().min(20).max(100) }).strict() }, ({ db, actor, body }) => acceptInvitation(db, actor, body.token));
