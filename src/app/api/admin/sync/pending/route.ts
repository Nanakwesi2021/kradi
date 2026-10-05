import { route } from "@/server/api/handler";
import { pendingDevices } from "@/server/admin/sync";

/** Devices reporting operations not yet sent, oldest first. */
export const GET = route({ auth: "admin" }, async ({ db, actor }) => ({ items: await pendingDevices(db, actor) }));
