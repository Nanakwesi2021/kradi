import { route } from "@/server/api/handler";
import { trialBalance } from "@/server/finance/journal";

export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db, req }) => {
  const m = new URL(req.url).searchParams.get("merchantId");
  return trialBalance(db, { merchantId: m && /^[0-9a-f-]{36}$/i.test(m) ? m : undefined });
});
