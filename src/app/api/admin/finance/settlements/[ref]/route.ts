import { route } from "@/server/api/handler";
import { batchDetail } from "@/server/finance/settlement";

export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db, params }) => batchDetail(db, params.ref ?? ""));
