import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { users, platformAdmins, sessions } from "@/server/db/schema";
import { randomToken, sha256 } from "@/server/secret";
import { sessionCookie, localeCookie } from "@/server/api/handler";
import { ADMIN_SESSION_TTL_MS } from "@/server/admin/rbac";

export const dynamic = "force-dynamic";

/**
 * DEVELOPMENT ONLY helper: Creates an authenticated platform_owner session
 * and redirects immediately to /admin. Disabled in production.
 */
export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production") {
    return new NextResponse(null, { status: 404 });
  }

  const db = await getDb();
  let [adminUser] = await db.select().from(users).where(eq(users.phone, "+212661234567")).limit(1);
  if (!adminUser) {
    [adminUser] = await db
      .insert(users)
      .values({
        phone: "+212661234567",
        name: "Admin Kredi",
        locale: "fr",
        status: "active",
      })
      .returning();
  }
  if (!adminUser) {
    return new NextResponse(null, { status: 500 });
  }

  const [adminRole] = await db
    .select()
    .from(platformAdmins)
    .where(and(eq(platformAdmins.userId, adminUser.id), eq(platformAdmins.status, "active")))
    .limit(1);

  if (!adminRole) {
    await db.insert(platformAdmins).values({
      userId: adminUser.id,
      role: "platform_owner",
      status: "active",
      reason: "dev-bootstrap",
    });
  }

  const token = randomToken(32);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ADMIN_SESSION_TTL_MS);

  await db.insert(sessions).values({
    userId: adminUser.id,
    tokenHash: sha256(token),
    reauthenticatedAt: now,
    expiresAt,
  });

  const url = new URL("/admin", req.url);
  const res = NextResponse.redirect(url);
  res.headers.append("Set-Cookie", sessionCookie(token, expiresAt));
  res.headers.append("Set-Cookie", localeCookie(adminUser.locale));
  return res;
}
