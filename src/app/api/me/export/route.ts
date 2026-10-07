import { route, json } from "@/server/api/handler";
import { customerExport } from "@/server/network/portability";

/** Everything KREDI holds about the signed-in person, as a JSON download. Rate-limited and audited. */
export const GET = route({ auth: "user" }, async ({ db, actor }) =>
  json(await customerExport(db, actor), { headers: { "Content-Disposition": `attachment; filename="kredi-my-data-${new Date().toISOString().slice(0, 10)}.json"` } }),
);
