import { route } from "@/server/api/handler";
import { adminWebhooks } from "@/server/domain/operations";

export const GET = route({ auth: "admin" }, async ({ db, actor, req }) => ({
  items: await adminWebhooks(db, actor, { outcome: new URL(req.url).searchParams.get("outcome") ?? undefined }),
}));
