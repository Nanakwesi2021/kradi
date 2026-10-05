import { route } from "@/server/api/handler";
import { permissionsOf } from "@/server/admin/rbac";
import { hasRecentStepUp } from "@/server/admin/core";

/** The signed-in admin: role, permissions (for showing controls only — every API checks again), step-up state. */
export const GET = route({ auth: "admin" }, async ({ actor }) => ({
  userId: actor.userId,
  name: actor.name,
  role: actor.adminRole,
  permissions: permissionsOf(actor.adminRole!),
  stepUpValid: hasRecentStepUp(actor),
}));
