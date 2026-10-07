import { z } from "zod";
import { route } from "@/server/api/handler";
import { acceptInvitation } from "@/server/network/connections";

/** The customer's explicit confirmation (scanning alone grants nothing). */
export const POST = route({ auth: "user", body: z.object({ token: z.string().min(10).max(120), displayName: z.string().trim().min(2).max(60) }).strict() }, ({ db, actor, body }) => acceptInvitation(db, actor, body.token, { displayName: body.displayName }));
