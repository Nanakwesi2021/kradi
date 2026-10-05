import { route } from "@/server/api/handler";
import { orgContext } from "@/server/org/scope";
import { invite, inviteInput } from "@/server/org/members";

/** Returns the token once; the inviter shares it as a link. Only the invited phone can accept it. */
export const POST = route({ auth: "user", body: inviteInput }, async ({ db, actor, params, body }) => invite(db, await orgContext(db, actor, params.orgId), body));
