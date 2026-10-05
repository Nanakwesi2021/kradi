import { route } from "@/server/api/handler";
import { deadLetters } from "@/server/admin/reliability";

/** Dead-lettered outbound webhook deliveries, reviewable (Phase 16 §20, §30). */
export const GET = route({ auth: "admin", permission: "notification.view" }, async ({ db, actor }) => ({ items: await deadLetters(db, actor) }));
