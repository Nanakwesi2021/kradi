import { z } from "zod";
import { route } from "@/server/api/handler";
import { grantRole, listAdmins } from "@/server/admin/admins";
import { ADMIN_ROLES } from "@/server/admin/rbac";

export const GET = route({ auth: "admin" }, ({ db, actor }) => listAdmins(db, actor));
export const POST = route({ auth: "admin", body: z.object({ phone: z.string().max(30), role: z.enum(ADMIN_ROLES), reason: z.string() }).strict() }, ({ db, actor, body }) =>
  grantRole(db, actor, body),
);
