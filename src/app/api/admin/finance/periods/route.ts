import { z } from "zod";
import { route } from "@/server/api/handler";
import { closePeriod, listPeriods, reopenPeriod, startPeriodClose } from "@/server/finance/journal";

export const GET = route({ auth: "admin", permission: "finance.view" }, async ({ db }) => ({ items: await listPeriods(db) }));

/** Same as /periods/[period], with the month in the body (the admin screen's month picker). */
export const POST = route(
  { auth: "admin", permission: "finance.configure", body: z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), action: z.enum(["start_close", "close", "reopen"]), confirm: z.literal(true).optional() }).strict() },
  ({ db, actor, body }) => (body.action === "start_close" ? startPeriodClose(db, actor, body.period) : body.action === "close" ? closePeriod(db, actor, body.period) : reopenPeriod(db, actor, body.period)),
);
