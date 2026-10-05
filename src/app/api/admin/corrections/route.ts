import { route } from "@/server/api/handler";
import { listCorrections } from "@/server/admin/transactions";

export const GET = route({ auth: "admin" }, async ({ db, actor, req }) => ({ items: await listCorrections(db, actor, new URL(req.url).searchParams.get("status") ?? undefined) }));
