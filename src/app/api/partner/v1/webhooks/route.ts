import { z } from "zod";
import { route } from "@/server/api/handler";
import { partnerCreateWebhook, partnerFromRequest } from "@/server/network/partners";
import { WEBHOOK_EVENT_TYPES } from "@/server/webhooks/engine";

export const POST = route(
  { auth: "none", csrfExempt: true, body: z.object({ url: z.string().url().max(500), events: z.array(z.enum(WEBHOOK_EVENT_TYPES)).max(WEBHOOK_EVENT_TYPES.length) }).strict() },
  async ({ db, req, requestId, body }) => partnerCreateWebhook(db, await partnerFromRequest(db, req, "webhook:receive", requestId), body),
);
