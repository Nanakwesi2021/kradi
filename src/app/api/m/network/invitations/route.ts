import { z } from "zod";
import { route } from "@/server/api/handler";
import { issueConnectInvitation } from "@/server/network/connections";

export const POST = route({ auth: "merchant", body: z.object({ mode: z.enum(["single", "poster"]) }).strict() }, ({ db, merchant, body }) => issueConnectInvitation(db, merchant, body));
