import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { caseCreate, createCase, listCases } from "@/server/admin/support";

export const GET = route({ auth: "admin" }, ({ db, actor, req }) => {
  const q = sp(req);
  return listCases(db, actor, { status: q.status, priority: q.priority, mine: q.mine === "1", cursor: q.cursor });
});
export const POST = route({ auth: "admin", body: caseCreate }, ({ db, actor, body }) => createCase(db, actor, body));
