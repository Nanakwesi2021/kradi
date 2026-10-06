import { route } from "@/server/api/handler";
import { listExceptions } from "@/server/finance/exceptions";

export const GET = route({ auth: "admin", permission: "finance.view" }, async ({ db, req }) => {
  const sp = new URL(req.url).searchParams;
  return { items: await listExceptions(db, { status: sp.get("status")?.split(",").filter(Boolean), severity: sp.get("severity") ?? undefined, provider: sp.get("provider") ?? undefined }) };
});
