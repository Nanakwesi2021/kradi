import { route } from "@/server/api/handler";
import { listProvidersForAdmin } from "@/server/marketplace/provider";
import type { ProviderStatus } from "@/server/db/schema";

export const GET = route({ auth: "admin" }, ({ db, req }) => {
  const url = new URL(req.url);
  const status = (url.searchParams.get("status") as ProviderStatus) ?? undefined;
  const limit = url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 50;
  const offset = url.searchParams.get("offset") ? Number(url.searchParams.get("offset")) : 0;

  return listProvidersForAdmin(db, { status, limit, offset });
});
