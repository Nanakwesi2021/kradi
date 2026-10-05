import { route } from "@/server/api/handler";
import { syncOperations } from "@/server/domain/sync";
import { schemas } from "@/lib/validation";

/**
 * Replays operations recorded on a device (Phase 6 sync protocol, see
 * docs/architecture.md › Offline sync). Each one is idempotent on its
 * operation id; authorization is evaluated now, not when it was recorded.
 */
export const POST = route({ auth: "merchant", body: schemas.sync }, ({ db, merchant, body }) => syncOperations(db, merchant, body));
