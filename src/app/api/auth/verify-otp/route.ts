import { z } from "zod";
import { json, localeCookie, route, sessionCookie } from "@/server/api/handler";
import { verifyOtp } from "@/server/auth/service";
import { loadMerchantContext } from "@/server/auth/context";
import { listMyAccounts } from "@/server/domain/portal";
import { schemas } from "@/lib/validation";

const body = schemas.verifyOtp.extend({ intent: z.enum(["merchant", "customer"]).default("merchant") });

export const POST = route({ auth: "none", body }, async ({ db, body, locale, req, requestId }) => {
  const { token, expiresAt, user } = await verifyOtp(db, body.phone, body.code, {
    locale,
    userAgent: req.headers.get("user-agent"),
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    requestId,
  });
  const actor = { userId: user.id, phone: user.phone, name: user.name, locale: user.locale, adminRole: null, sessionId: "", requestId };
  const merchant = await loadMerchantContext(db, actor);
  const accounts = merchant ? [] : await listMyAccounts(db, actor);
  const next = merchant ? "/m" : accounts.length > 0 || body.intent === "customer" ? "/c" : "/onboarding";
  const headers = new Headers();
  headers.append("Set-Cookie", sessionCookie(token, expiresAt));
  headers.append("Set-Cookie", localeCookie(user.locale));
  return json({ data: { next }, requestId }, { headers });
});
