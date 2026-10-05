import { route } from "@/server/api/handler";
import { listMyPushDevices, registerPushDevice } from "@/server/domain/push";
import { schemas } from "@/lib/validation";

/** Push devices of the signed-in user (stored; push sending NOT CONFIGURED). */
export const GET = route({ auth: "user" }, async ({ db, actor }) => ({ items: await listMyPushDevices(db, actor) }));
export const POST = route({ auth: "user", body: schemas.pushDevice }, ({ db, actor, body }) => registerPushDevice(db, actor, body));
