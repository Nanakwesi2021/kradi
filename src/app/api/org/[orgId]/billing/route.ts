import { route } from "@/server/api/handler";
import { orgContext } from "@/server/org/scope";
import { orgBilling } from "@/server/org/reports";

export const GET = route({ auth: "user" }, async ({ db, actor, params }) => orgBilling(db, await orgContext(db, actor, params.orgId)));
