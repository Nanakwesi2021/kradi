import { z } from "zod";
import { route } from "@/server/api/handler";
import { listMyExports, requestExport } from "@/server/admin/exports";

const body = z
  .object({
    kind: z.string().max(40),
    filters: z.record(z.string(), z.string().max(80)).default({}),
    includePersonalData: z.boolean().default(false),
  })
  .strict();

export const GET = route({ auth: "admin" }, async ({ db, actor }) => ({ items: await listMyExports(db, actor) }));
export const POST = route({ auth: "admin", body }, ({ db, actor, body }) => requestExport(db, actor, body));
