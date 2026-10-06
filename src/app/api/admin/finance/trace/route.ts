import { route } from "@/server/api/handler";
import { moneyTrace } from "@/server/finance/trace";

/** Money trace from a payment id, refund id, provider reference or ledger reference (§53). */
export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db, actor, req }) => moneyTrace(db, actor, new URL(req.url).searchParams.get("q") ?? ""));
