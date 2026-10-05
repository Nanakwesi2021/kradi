import { route } from "@/server/api/handler";
import { recordCashSale } from "@/server/domain/ledger";
import { schemas } from "@/lib/validation";

/** Record a cash sale (`sales:write`). Idempotent on the body's operation id; never touches customer balances. */
export const POST = route({ auth: "merchant", apiScope: "sales:write", body: schemas.cashSale }, ({ db, merchant, body }) => recordCashSale(db, merchant, body));
