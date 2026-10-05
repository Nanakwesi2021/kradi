import { route } from "@/server/api/handler";
import { myLedger } from "@/server/domain/portal";
import { parseAccountLedgerQuery } from "@/server/api/query";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const GET = route({ auth: "user" }, ({ db, actor, params, req }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return myLedger(db, actor, id.data, parseAccountLedgerQuery(req));
});
