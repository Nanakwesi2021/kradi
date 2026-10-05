import "server-only";
import { CURSOR_AT, type LedgerFilter } from "../domain/ledger";

const FILTERS: LedgerFilter[] = ["all", "credits", "payments", "reversals"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (v: string | null) => (v && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : undefined);
const UUID = /^[0-9a-f-]{36}$/i;

/** Account ledger cursor: ?filter=&beforeSeq= (positive integer). */
export function parseAccountLedgerQuery(req: Request | URLSearchParams) {
  const sp = req instanceof URLSearchParams ? req : new URL(req.url).searchParams;
  const filter = FILTERS.find((f) => f === sp.get("filter")) ?? "all";
  const n = Number(sp.get("beforeSeq"));
  const beforeSeq = Number.isSafeInteger(n) && n > 0 ? n : undefined;
  return { filter, beforeSeq };
}

/** Shop ledger: ?filter=&status=&account=&from=&to=&beforeAt=&beforeId= (all optional, all validated). */
export function parseShopLedgerQuery(req: Request | URLSearchParams) {
  const sp = req instanceof URLSearchParams ? req : new URL(req.url).searchParams;
  const filter = FILTERS.find((f) => f === sp.get("filter")) ?? "all";
  const status = (["posted", "reversed"] as const).find((s) => s === sp.get("status"));
  const account = sp.get("account");
  const at = sp.get("beforeAt");
  const id = sp.get("beforeId");
  const before = at && id && UUID.test(id) && CURSOR_AT.test(at) ? { at, id } : undefined;
  return {
    filter,
    status,
    accountId: account && UUID.test(account) ? account : undefined,
    from: validDay(sp.get("from")),
    to: validDay(sp.get("to")),
    before,
  };
}
