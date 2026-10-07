import { z } from "zod";
import { route } from "@/server/api/handler";
import { rollback, setDeployment } from "@/server/intelligence/registry";

/** Deploy / shadow / roll back a model version (intelligence.manage + step-up; audited; reversible). */
export const POST = route(
  {
    auth: "admin",
    permission: "intelligence.manage",
    body: z
      .object({ action: z.enum(["deploy", "shadow", "rollback"]), version: z.string().max(60).nullable().optional(), reason: z.string().trim().min(10).max(500), confirm: z.literal(true).optional() })
      .strict(),
  },
  ({ db, actor, params, body }) => {
    const id = params.id ?? "";
    if (body.action === "rollback") return rollback(db, actor, id, body.reason);
    return body.action === "deploy" ? setDeployment(db, actor, id, { active: body.version ?? null, reason: body.reason }, "deploy") : setDeployment(db, actor, id, { shadow: body.version ?? null, reason: body.reason }, "shadow");
  },
);
