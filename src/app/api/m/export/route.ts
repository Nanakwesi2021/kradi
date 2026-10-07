import { route, json } from "@/server/api/handler";
import { merchantExport } from "@/server/network/portability";

/** The shop's own data (owner), as a JSON download. Rate-limited and audited. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant }) =>
  json(await merchantExport(db, merchant), { headers: { "Content-Disposition": `attachment; filename="kredi-shop-export-${new Date().toISOString().slice(0, 10)}.json"` } }),
);
