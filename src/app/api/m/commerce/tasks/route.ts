import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { listTasks } from "@/server/commerce/automation";

export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const s = query(req).status;
  return listTasks(db, merchant, { status: s === "done" || s === "dismissed" ? s : "open" });
});
