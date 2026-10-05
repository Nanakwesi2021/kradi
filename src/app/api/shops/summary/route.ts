import { route } from "@/server/api/handler";
import { getMerchantDashboard } from "@/server/domain/dashboard";

/**
 * Merchant financial summary. Definitions: docs/financial-metrics.md.
 * Shop-wide totals are null for staff (role model).
 */
export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => ({
  currency: "MAD",
  timezone: merchant.shop.timezone,
  ...(await getMerchantDashboard(db, merchant)),
}));
