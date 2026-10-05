import { route } from "@/server/api/handler";
import { recordCashSale } from "@/server/domain/ledger";
import { schemas } from "@/lib/validation";

export const POST = route({ auth: "merchant", body: schemas.cashSale }, ({ db, merchant, body }) =>
  recordCashSale(db, merchant, body),
);
