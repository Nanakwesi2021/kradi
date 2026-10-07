import { route } from "@/server/api/handler";
import { searchDirectory } from "@/server/network/directory";

/** Public directory search: opted-in profiles only, 20 per page, rate-limited per caller (Phase 19 §19, §38–§39). */
export const GET = route({ auth: "none" }, ({ db, req }) => {
  const u = new URL(req.url);
  const caller = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const offset = Number(u.searchParams.get("offset") ?? 0);
  return searchDirectory(db, caller, { text: u.searchParams.get("q") ?? undefined, city: u.searchParams.get("city") ?? undefined, category: u.searchParams.get("category") ?? undefined, offset: Number.isFinite(offset) ? offset : 0 });
});
