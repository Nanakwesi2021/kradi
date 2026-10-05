import { z } from "zod";
import { route } from "@/server/api/handler";
import { updateFinding } from "@/server/integrity/checks";

/** Acknowledge or resolve a finding (resolution text required). Never changes financial data. */
export const PATCH = route(
  { auth: "admin", permission: "ledger.reconcile", body: z.object({ status: z.enum(["acknowledged", "resolved"]), resolution: z.string().trim().max(1000).optional() }).strict() },
  ({ db, actor, params, body }) => updateFinding(db, actor, params.ref ?? "", body),
);
