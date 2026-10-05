import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { orgContext } from "@/server/org/scope";
import { revokeInvitation } from "@/server/org/members";

export const DELETE = route({ auth: "user" }, async ({ db, actor, params }) => {
  if (!params.invitationId || !/^[0-9a-f-]{36}$/.test(params.invitationId)) throw new AppError("NOT_FOUND");
  return revokeInvitation(db, await orgContext(db, actor, params.orgId), params.invitationId);
});
