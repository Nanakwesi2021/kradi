import { route } from "@/server/api/handler";
import { financeOverview } from "@/server/finance/overview";

/** Finance dashboard data (Phase 17 §40): reconciliation, exceptions, settlement, journal, fees, periods. */
export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db }) => financeOverview(db));
