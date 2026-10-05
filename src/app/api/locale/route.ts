import { json, localeCookie, route } from "@/server/api/handler";
import { setUserLocale } from "@/server/auth/service";
import { updateMyPreferences } from "@/server/domain/portal";
import { schemas } from "@/lib/validation";

export const POST = route({ auth: "none", body: schemas.locale }, async ({ db, body, actor, requestId }) => {
  if (actor) {
    await setUserLocale(db, actor.userId, body.locale);
    // A customer's SMS follow the language they chose (no-op for merchants without a customer record).
    await updateMyPreferences(db, actor, { locale: body.locale }).catch(() => null);
  }
  return json({ data: { locale: body.locale }, requestId }, { headers: { "Set-Cookie": localeCookie(body.locale) } });
});
