import { z } from "zod";
import { route } from "@/server/api/handler";
import { exceptionDetail, moveException } from "@/server/finance/exceptions";

export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db, params }) => exceptionDetail(db, params.ref ?? ""));

/** Investigate / escalate / resolve / waive (written resolution; large waivers need a second admin). Never deletes. */
export const PATCH = route(
  {
    auth: "admin",
    permission: "finance.reconcile",
    body: z.object({ to: z.enum(["investigating", "resolved", "waived", "escalated"]), note: z.string().trim().max(1000).optional(), resolution: z.string().trim().max(2000).optional(), assignTo: z.string().uuid().nullable().optional() }).strict(),
  },
  ({ db, actor, params, body }) => moveException(db, actor, params.ref ?? "", body),
);
