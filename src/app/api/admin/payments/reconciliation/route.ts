import { route } from "@/server/api/handler";
import { reconciliationView } from "@/server/admin/ops";

/** Latest (or ?runId=) payment reconciliation, as MATCH / MISMATCH / MISSING PROVIDER RECORD / MISSING KREDI RECORD. */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => reconciliationView(db, actor, new URL(req.url).searchParams.get("runId") ?? undefined));
