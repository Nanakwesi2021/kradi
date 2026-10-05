import { z } from "zod";
import { route } from "@/server/api/handler";
import { listFlags, setFlag } from "@/server/admin/flags";

export const GET = route({ auth: "admin" }, async ({ db, actor }) => ({ items: await listFlags(db, actor) }));
export const PUT = route(
  { auth: "admin", body: z.object({ flag: z.string().max(60), enabled: z.boolean(), shopId: z.string().uuid().nullable().optional(), reason: z.string() }).strict() },
  ({ db, actor, body }) => setFlag(db, actor, body),
);
