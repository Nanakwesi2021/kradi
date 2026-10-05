import { route } from "@/server/api/handler";
import { findSimilarNames } from "@/server/domain/customers";

/** Similar names in this shop only (Phase 1 §11.5), for the "Nouveau client" form. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant, req }) => {
  const name = new URL(req.url).searchParams.get("name")?.slice(0, 60) ?? "";
  const items = await findSimilarNames(db, merchant, name);
  return { items: items.map((a) => ({ id: a.id, name: a.name, phoneEnd: a.phone.slice(-4), balanceMinor: a.balanceMinor })) };
});
