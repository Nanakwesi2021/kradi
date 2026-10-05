import { route } from "@/server/api/handler";
import { createCustomer, searchAccounts, type AccountFilter } from "@/server/domain/customers";
import { schemas } from "@/lib/validation";

const FILTERS: AccountFilter[] = ["owing", "overdue", "near_limit", "all"];

/** Search by name, phone or reference. Cursor pagination: ?cursor=<nextCursor>. */
export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const sp = new URL(req.url).searchParams;
  return searchAccounts(db, merchant, {
    q: sp.get("q")?.slice(0, 60) ?? undefined,
    filter: FILTERS.find((f) => f === sp.get("filter")) ?? "all",
    cursor: sp.get("cursor") ?? undefined,
  });
});

export const POST = route({ auth: "merchant", body: schemas.createCustomer }, ({ db, merchant, body }) => createCustomer(db, merchant, body));
