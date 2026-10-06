import { z } from "zod";
import { route } from "@/server/api/handler";
import { closePeriod, reopenPeriod, startPeriodClose } from "@/server/finance/journal";

/** Clearing-journal period close: start (blocks postings), close (with evidence), or reopen a closing period. */
export const POST = route({ auth: "admin", permission: "finance.configure", body: z.object({ action: z.enum(["start_close", "close", "reopen"]) }).strict() }, ({ db, actor, params, body }) => {
  const p = params.period ?? "";
  return body.action === "start_close" ? startPeriodClose(db, actor, p) : body.action === "close" ? closePeriod(db, actor, p) : reopenPeriod(db, actor, p);
});
