import { route } from "@/server/api/handler";
import { searchPayments } from "@/server/finance/search";

const date = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v) : undefined);
const int = (v: string | null) => (v && /^\d{1,12}$/.test(v) ? Number(v) : undefined);
const uuid = (v: string | null) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

/** Payment search by id, provider/ledger reference, merchant, shop, status, amount, dates, reconciliation state (§65). */
export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db, actor, req }) => {
  const sp = new URL(req.url).searchParams;
  const rec = sp.get("reconciliation");
  return searchPayments(db, actor, {
    q: sp.get("q") ?? undefined,
    merchantId: uuid(sp.get("merchantId")),
    shopId: uuid(sp.get("shopId")),
    status: sp.get("status") ?? undefined,
    ledgerStatus: sp.get("ledgerStatus") ?? undefined,
    minMinor: int(sp.get("minMinor")),
    maxMinor: int(sp.get("maxMinor")),
    from: date(sp.get("from")),
    to: date(sp.get("to")),
    reconciliation: rec === "matched" || rec === "exception" || rec === "unreconciled" ? rec : undefined,
  });
});
