import { route } from "@/server/api/handler";
import { adminSyncDevices } from "@/server/domain/operations";

/** Admin: devices with their reported queue, version and last sync (Phase 6 §51). */
export const GET = route({ auth: "admin" }, async ({ db, actor, req }) => {
  const q = new URL(req.url).searchParams;
  return adminSyncDevices(db, actor, { deviceId: q.get("deviceId") ?? undefined, shopId: q.get("shopId") ?? undefined });
});
