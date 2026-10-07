import { z } from "zod";
import { route } from "@/server/api/handler";
import { setMembership } from "@/server/network/directory";

export const PUT = route({ auth: "merchant", body: z.object({ status: z.enum(["active", "revoked"]), reason: z.string().trim().max(300).optional() }).strict() }, ({ db, merchant, body }) => setMembership(db, merchant, body.status, body.reason));
