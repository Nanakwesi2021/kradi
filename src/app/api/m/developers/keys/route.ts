import { z } from "zod";
import { route } from "@/server/api/handler";
import { API_SCOPES, createApiKey, listApiKeys } from "@/server/auth/api_keys";

/** Owner: this shop's API keys (prefix only, never the key). */
export const GET = route({ auth: "merchant" }, ({ db, merchant }) => listApiKeys(db, merchant));

const body = z
  .object({
    name: z.string().trim().min(2).max(60),
    scopes: z.array(z.enum(API_SCOPES)).min(1).max(API_SCOPES.length),
    expiresInDays: z.number().int().min(1).max(730).optional(),
  })
  .strict();

/** Owner: new key; the plain key is in this response only. */
export const POST = route({ auth: "merchant", body }, ({ db, merchant, body }) => createApiKey(db, merchant, body));
