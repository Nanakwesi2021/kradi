import { route } from "@/server/api/handler";
import { listShopPayments } from "@/server/domain/payments";

/** Merchant: the shop's online payments with their true state (§43). */
export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => ({ items: await listShopPayments(db, merchant) }));
