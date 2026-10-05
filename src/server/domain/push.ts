import "server-only";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { pushDevices } from "../db/schema";
import { AppError } from "../errors";
import { sha256 } from "../secret";
import type { Actor } from "../auth/context";

/**
 * Push device registry (Phase 5 §39). Push sending is NOT CONFIGURED (no
 * VAPID/FCM/APNs keys), so tokens are stored for later and never used today.
 * A token belongs to the signed-in user only; the same token registered again
 * moves to the new user (a shared phone) and is re-activated.
 */
export async function registerPushDevice(db: Db, actor: Actor, input: { platform: "web" | "android" | "ios"; token: string }) {
  const tokenHash = sha256(input.token);
  const [row] = await db
    .insert(pushDevices)
    .values({ userId: actor.userId, platform: input.platform, token: input.token, tokenHash })
    .onConflictDoUpdate({ target: pushDevices.tokenHash, set: { userId: actor.userId, platform: input.platform, status: "active", revokedAt: null, lastActiveAt: new Date() } })
    .returning({ id: pushDevices.id, platform: pushDevices.platform, status: pushDevices.status });
  return row!;
}

export async function revokePushDevice(db: Db, actor: Actor, id: string) {
  const [row] = await db
    .update(pushDevices)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(and(eq(pushDevices.id, id), eq(pushDevices.userId, actor.userId)))
    .returning({ id: pushDevices.id });
  if (!row) throw new AppError("NOT_FOUND");
  return { revoked: true };
}

export async function listMyPushDevices(db: Db, actor: Actor) {
  return db
    .select({ id: pushDevices.id, platform: pushDevices.platform, status: pushDevices.status, lastActiveAt: pushDevices.lastActiveAt })
    .from(pushDevices)
    .where(eq(pushDevices.userId, actor.userId));
}
