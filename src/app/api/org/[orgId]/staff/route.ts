import { route } from "@/server/api/handler";
import { orgContext } from "@/server/org/scope";
import { listStaff } from "@/server/org/members";

export const GET = route({ auth: "user" }, async ({ db, actor, params }) => listStaff(db, await orgContext(db, actor, params.orgId)));
