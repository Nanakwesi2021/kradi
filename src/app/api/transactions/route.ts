import { route } from "@/server/api/handler";
import { requirePermission } from "@/server/auth/context";
import { listShopLedger } from "@/server/domain/ledger";
import { parseShopLedgerQuery } from "@/server/api/query";

/**
 * Shop transaction history, newest first, filtered server-side.
 * ?filter=all|credits|payments|reversals &status=posted|reversed &account=<id>
 * &from=YYYY-MM-DD &to=YYYY-MM-DD (shop timezone). Cursor: next.at + next.id → ?beforeAt=&beforeId=
 * A transaction reference is looked up with /api/transactions/by-reference/<ref>.
 */
export const GET = route({ auth: "merchant" }, async ({ db, merchant, req }) => {
  await requirePermission(db, merchant, "customer.read");
  return listShopLedger(db, merchant.shop.id, { ...parseShopLedgerQuery(req), timezone: merchant.shop.timezone });
});
