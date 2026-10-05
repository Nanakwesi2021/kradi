import { route } from "@/server/api/handler";
import { requestOtp } from "@/server/auth/service";
import { schemas } from "@/lib/validation";

export const POST = route({ auth: "none", body: schemas.requestOtp }, async ({ db, body, locale, requestId }) => {
  const { expiresAt } = await requestOtp(db, body.phone, locale, requestId);
  return { expiresAt: expiresAt.toISOString(), resendAfterSeconds: 60 };
});
