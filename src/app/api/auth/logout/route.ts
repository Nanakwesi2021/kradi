import { clearSessionCookie, json, route } from "@/server/api/handler";
import { logout } from "@/server/auth/service";

export const POST = route({ auth: "user" }, async ({ db, actor, requestId }) => {
  await logout(db, actor);
  return json({ data: { next: "/welcome" }, requestId }, { headers: { "Set-Cookie": clearSessionCookie() } });
});
