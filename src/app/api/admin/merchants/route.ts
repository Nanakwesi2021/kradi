import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { searchMerchants } from "@/server/admin/merchants";

/** ?q=&status=&cursor= — server-side, one page. */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => {
  const q = sp(req);
  return searchMerchants(db, actor, { q: q.q, status: q.status, cursor: q.cursor });
});
