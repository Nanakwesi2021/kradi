import { route } from "@/server/api/handler";
import { createCustomer, searchAccounts, type AccountFilter } from "@/server/domain/customers";
import { schemas } from "@/lib/validation";

const FILTERS: AccountFilter[] = ["owing", "overdue", "near_limit", "all"];

/**
 * Public API v1 (docs/ENTERPRISE_API.md). Session or API key (`customers:read`).
 * Cursor-paginated, bounded page size, the key's own shop only.
 */
export const GET = route({ auth: "merchant", apiScope: "customers:read" }, ({ db, merchant, req }) => {
  const sp = new URL(req.url).searchParams;
  return searchAccounts(db, merchant, {
    q: sp.get("q")?.slice(0, 60) ?? undefined,
    filter: FILTERS.find((f) => f === sp.get("filter")) ?? "all",
    cursor: sp.get("cursor") ?? undefined,
  });
});

/** Create a customer and account (`customers:write`). Same rules and audit as the app. */
export const POST = route({ auth: "merchant", apiScope: "customers:write", body: schemas.createCustomer }, ({ db, merchant, body }) => createCustomer(db, merchant, body));
