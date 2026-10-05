import { route } from "@/server/api/handler";
import { myOrganizations } from "@/server/org/scope";

/** Organizations the caller belongs to, with their role and scope. */
export const GET = route({ auth: "user" }, async ({ db, actor }) => ({ items: await myOrganizations(db, actor) }));
