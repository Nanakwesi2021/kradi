import { z } from "zod";
import { route } from "@/server/api/handler";
import { issuePartnerToken } from "@/server/network/partners";

/** client_credentials for one installation → 1-hour bearer token. Server-to-server (no cookie, no CSRF). */
export const POST = route(
  { auth: "none", csrfExempt: true, body: z.object({ client_id: z.string().max(80), client_secret: z.string().max(120), installation_id: z.string().uuid() }).strict() },
  ({ db, body }) => issuePartnerToken(db, { clientId: body.client_id, clientSecret: body.client_secret, installationId: body.installation_id }),
);
