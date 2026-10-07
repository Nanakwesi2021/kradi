import { route } from "@/server/api/handler";
import { reconciliationAssist } from "@/server/finance/assist";

/** Reconciliation assistance: priority, explanation, grouping, candidate matches. Read-only; acting is the exception workflow. */
export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db, actor }) => reconciliationAssist(db, actor));
