import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { searchCustomers } from "@/server/admin/customers";

/** ?q= (name, phone or A-reference; at least 2 characters) — no browsing. */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => {
  const q = sp(req);
  return searchCustomers(db, actor, { q: q.q, cursor: q.cursor });
});
