import { route } from "@/server/api/handler";
import { requestOtp } from "@/server/auth/service";

/** Sends a step-up code to the signed-in admin's own phone (rate-limited like login). */
export const POST = route({ auth: "admin" }, async ({ db, actor, locale, requestId }) => {
  const { expiresAt } = await requestOtp(db, actor.phone, locale, requestId);
  return { expiresAt };
});
