import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { adminFindPayments } from "@/server/domain/operations";
import { paymentOperations } from "@/server/admin/ops";

/** ?q= lookup (id / provider reference), else the operations view: ?status=&provider=&shopId=&from=&to=&cursor= */
export const GET = route({ auth: "admin" }, async ({ db, actor, req }) => {
  const q = sp(req);
  if (q.q) return { items: await adminFindPayments(db, actor, { search: q.q.slice(0, 120), status: q.status }) };
  return paymentOperations(db, actor, q);
});
