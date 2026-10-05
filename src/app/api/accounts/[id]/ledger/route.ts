import { route } from "@/server/api/handler";
import { getAccount } from "@/server/domain/customers";
import { listAccountLedger } from "@/server/domain/ledger";
import { parseAccountLedgerQuery } from "@/server/api/query";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Customer ledger, newest first, 20 per page. Cursor: next.beforeSeq → ?beforeSeq= */
export const GET = route({ auth: "merchant" }, async ({ db, merchant, params, req }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  const account = await getAccount(db, merchant, id.data);
  return listAccountLedger(db, { shopId: merchant.shop.id, accountId: account.id }, parseAccountLedgerQuery(req));
});
