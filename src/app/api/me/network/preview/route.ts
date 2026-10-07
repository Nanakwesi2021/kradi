import { z } from "zod";
import { route } from "@/server/api/handler";
import { previewInvitation } from "@/server/network/connections";

export const POST = route({ auth: "user", body: z.object({ token: z.string().min(10).max(120) }).strict() }, ({ db, actor, body }) => previewInvitation(db, actor, body.token));
