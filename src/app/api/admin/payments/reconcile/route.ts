import { route } from "@/server/api/handler";
import { reconcilePayments } from "@/server/domain/payments";

/** Admin: payment ↔ provider ↔ ledger reconciliation. Records findings, repairs nothing. */
export const POST = route({ auth: "admin" }, ({ db, actor }) => reconcilePayments(db, actor));
