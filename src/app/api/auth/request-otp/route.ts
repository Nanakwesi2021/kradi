import { route } from "@/server/api/handler";
import { requestOtp } from "@/server/auth/service";
import { schemas } from "@/lib/validation";

export const POST = route({ auth: "none", body: schemas.requestOtp }, async ({ db, body, locale, req, requestId }) => {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const { expiresAt } = await requestOtp(db, body.phone, locale, requestId, { ip });
  return { expiresAt: expiresAt.toISOString(), resendAfterSeconds: 60 };
});
