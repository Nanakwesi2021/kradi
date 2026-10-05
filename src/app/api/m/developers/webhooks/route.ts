import { z } from "zod";
import { route } from "@/server/api/handler";
import { createWebhook, listWebhooks } from "@/server/webhooks/manage";

export const GET = route({ auth: "merchant" }, ({ db, merchant }) => listWebhooks(db, merchant));

const body = z.object({ url: z.string().trim().max(500), events: z.array(z.string().max(40)).max(20).default(["*"]) }).strict();

/** Owner: register an HTTPS endpoint; the signing secret is in this response only. */
export const POST = route({ auth: "merchant", body }, ({ db, merchant, body }) => createWebhook(db, merchant, body));
