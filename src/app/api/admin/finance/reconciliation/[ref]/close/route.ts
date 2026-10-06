import { route } from "@/server/api/handler";
import { closeRun } from "@/server/finance/reconciliation";

export const POST = route({ auth: "admin", permission: "finance.reconcile" }, ({ db, actor, params }) => closeRun(db, actor, params.ref ?? ""));
