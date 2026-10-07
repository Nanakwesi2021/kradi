import { z } from "zod";
import { route } from "@/server/api/handler";
import { applyAsProvider, getProviderByMerchant } from "@/server/marketplace/provider";

const applyProviderSchema = z
  .object({
    name: z.string().trim().min(3).max(120),
    categoryCodes: z.array(z.string().min(1)).min(1),
    businessRegistration: z.string().trim().max(64).optional().nullable(),
    ice: z.string().trim().regex(/^\d{9,15}$/, "ICE must be 9-15 digits").optional().nullable(),
    phone: z.string().trim().regex(/^\+212[5-7]\d{8}$/, "Valid Moroccan phone required"),
    email: z.string().trim().email(),
    supportEmail: z.string().trim().email().optional().nullable(),
    operatingRegions: z.array(z.string()).default(["all_morocco"]),
    description: z.string().trim().max(2000).optional().nullable(),
  })
  .strict();

export const GET = route({ auth: "merchant" }, ({ db, merchant }) => {
  return getProviderByMerchant(db, merchant.shop.merchantId);
});

export const POST = route(
  { auth: "merchant", body: applyProviderSchema },
  ({ db, merchant, body }) => applyAsProvider(db, merchant, body)
);
