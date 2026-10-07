import { z } from "zod";
import { route } from "@/server/api/handler";
import { upsertProfile } from "@/server/network/directory";
import { SHOP_CATEGORIES, SHOP_SERVICES } from "@/server/network/model";

const body = z
  .object({
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9-]{1,46}[a-z0-9])?$/),
    displayName: z.string().trim().min(2).max(60),
    category: z.enum(SHOP_CATEGORIES),
    city: z.string().trim().min(2).max(60),
    area: z.string().trim().max(60).nullable().optional(),
    services: z.array(z.enum(SHOP_SERVICES)).max(SHOP_SERVICES.length),
    languages: z.array(z.enum(["fr", "ar", "en"])).max(3),
    openingHours: z.string().trim().max(120).nullable().optional(),
    isPublic: z.boolean(),
    indexable: z.boolean(),
  })
  .strict();

/** Public profile: closed fields only; location never finer than an area; indexing is a separate opt-in. */
export const PUT = route({ auth: "merchant", body }, ({ db, merchant, body }) => upsertProfile(db, merchant, body));
