import "server-only";
import { randomInt } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Locale } from "@/i18n/config";
import { renderTemplate } from "@/notifications/templates";
import { normalizeMoroccanMobile } from "@/lib/phone";
import { getSmsProvider } from "@/integrations/sms/provider";
import type { Db, Executor } from "../db/client";
import { otpChallenges, platformAdmins, rateLimits, sessions, users } from "../db/schema";
import { ADMIN_SESSION_TTL_MS } from "../admin/rbac";
import { AppError } from "../errors";
import { hmac, randomToken, safeEqual, sha256 } from "../secret";
import { writeAudit } from "../domain/audit";
import type { Actor } from "./context";

export const SESSION_COOKIE = "kredi_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
const OTP_PER_PHONE_10MIN = 3;
const OTP_PER_PHONE_DAY = 10;
const MINUTE = 60_000;

/** Sliding-window counter in rate_limits; true when the bucket is full (and the attempt is not counted). */
export async function hitRateLimit(db: Executor, bucket: string, max: number, windowMs: number): Promise<boolean> {
  const since = new Date(Date.now() - windowMs);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(rateLimits)
    .where(and(eq(rateLimits.bucket, bucket), gt(rateLimits.createdAt, since)));
  if ((row?.n ?? 0) >= max) return true;
  await db.insert(rateLimits).values({ bucket });
  return false;
}

const codeHash = (phone: string, code: string) => hmac(`otp:${phone}:${code}`);

export async function requestOtp(
  db: Db,
  rawPhone: string,
  locale: Locale,
  requestId: string,
  options: { ip?: string | null; enforceCooldown?: boolean } = {},
) {
  const phone = normalizeMoroccanMobile(rawPhone);
  if (!phone) throw new AppError("VALIDATION", { fields: { phone: "phone" } });

  if (options.enforceCooldown) {
    if (await hitRateLimit(db, `otp:cooldown:${phone}`, 1, 60 * 1000)) {
      throw new AppError("RATE_LIMITED", { reason: "cooldown_active", cooldownSeconds: 60 });
    }
  }

  if (
    (await hitRateLimit(db, `otp:10m:${phone}`, OTP_PER_PHONE_10MIN, 10 * MINUTE)) ||
    (await hitRateLimit(db, `otp:day:${phone}`, OTP_PER_PHONE_DAY, 24 * 60 * MINUTE))
  ) {
    throw new AppError("RATE_LIMITED");
  }

  if (options.ip) {
    const cleanIp = options.ip.split(",")[0]!.trim();
    if (cleanIp.length > 0 && (await hitRateLimit(db, `otp:ip:10m:${cleanIp}`, 10, 10 * MINUTE))) {
      throw new AppError("RATE_LIMITED", { reason: "ip_rate_limited" });
    }
  }

  const provider = getSmsProvider();
  if (!provider) throw new AppError("SMS_UNAVAILABLE");

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);
  await db.insert(otpChallenges).values({ phone, codeHash: codeHash(phone, code), expiresAt });
  try {
    await provider.send(db, phone, renderTemplate(locale, "account_access_code", { code }));
  } catch {
    throw new AppError("SMS_UNAVAILABLE");
  }
  await writeAudit(db, {
    shopId: null,
    actorUserId: null,
    action: "auth.otp_requested",
    entityType: "phone",
    entityId: sha256(phone),
    requestId,
  });
  return { phone, expiresAt };
}

/**
 * Checks a code against the latest open challenge for a phone (attempt
 * counting, lockout, failure audit). Does not consume it. Shared by login
 * and admin step-up so both have the same protections.
 */
async function checkOtpCode(db: Db, phone: string, code: string, requestId: string) {
  if (!/^\d{6}$/.test(code)) throw new AppError("VALIDATION", { fields: { code: "code" } });
  const [challenge] = await db
    .select()
    .from(otpChallenges)
    .where(and(eq(otpChallenges.phone, phone), isNull(otpChallenges.consumedAt)))
    .orderBy(desc(otpChallenges.createdAt))
    .limit(1);

  if (!challenge || challenge.expiresAt.getTime() < Date.now()) throw new AppError("OTP_EXPIRED");
  if (challenge.attempts >= OTP_MAX_ATTEMPTS) throw new AppError("OTP_LOCKED");

  if (!safeEqual(challenge.codeHash, codeHash(phone, code))) {
    await db
      .update(otpChallenges)
      .set({ attempts: challenge.attempts + 1 })
      .where(eq(otpChallenges.id, challenge.id));
    await writeAudit(db, {
      shopId: null,
      actorUserId: null,
      action: "auth.login_failed",
      entityType: "phone",
      entityId: sha256(phone),
      requestId,
    });
    const left = OTP_MAX_ATTEMPTS - challenge.attempts - 1;
    throw new AppError(left > 0 ? "OTP_INVALID" : "OTP_LOCKED", { attemptsLeft: left });
  }
  return challenge;
}

/**
 * Admin step-up (Phase 7 §54–55): the signed-in admin proves possession of
 * their phone again with a fresh code. Refreshes the session's
 * reauthenticated_at; does not create a session.
 */
export async function verifyStepUp(db: Db, actor: Actor, code: string) {
  try {
    const challenge = await checkOtpCode(db, actor.phone, code, actor.requestId);
    const consumed = await db
      .update(otpChallenges)
      .set({ consumedAt: new Date() })
      .where(and(eq(otpChallenges.id, challenge.id), isNull(otpChallenges.consumedAt)))
      .returning({ id: otpChallenges.id });
    if (!consumed.length) throw new AppError("OTP_EXPIRED");
  } catch (e) {
    await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "admin.step_up_failed", entityType: "session", entityId: actor.sessionId, requestId: actor.requestId, metadata: { role: actor.adminRole, code: e instanceof AppError ? e.code : "INTERNAL" } });
    throw e;
  }
  const at = new Date();
  await db.update(sessions).set({ reauthenticatedAt: at }).where(eq(sessions.id, actor.sessionId));
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "admin.step_up", entityType: "session", entityId: actor.sessionId, requestId: actor.requestId, metadata: { role: actor.adminRole } });
  return { reauthenticatedAt: at.toISOString() };
}

export async function verifyOtp(
  db: Db,
  rawPhone: string,
  code: string,
  meta: { locale: Locale; userAgent: string | null; requestId: string; ip?: string | null },
) {
  const phone = normalizeMoroccanMobile(rawPhone);
  if (!phone || !/^\d{6}$/.test(code)) throw new AppError("VALIDATION", { fields: { code: "code" } });
  const challenge = await checkOtpCode(db, phone, code, meta.requestId);

  return db.transaction(async (tx) => {
    // Consume atomically: a code can open exactly one session.
    const consumed = await tx
      .update(otpChallenges)
      .set({ consumedAt: new Date() })
      .where(and(eq(otpChallenges.id, challenge.id), isNull(otpChallenges.consumedAt)))
      .returning({ id: otpChallenges.id });
    if (consumed.length === 0) throw new AppError("OTP_EXPIRED");

    const [user] = await tx
      .insert(users)
      .values({ phone, locale: meta.locale })
      .onConflictDoUpdate({ target: users.phone, set: { updatedAt: new Date() } })
      .returning();
    if (!user) throw new AppError("INTERNAL");
    if (user.status !== "active") throw new AppError("FORBIDDEN", { reason: "user_suspended" });

    const token = randomToken(32);
    // Platform administrators get short sessions (Phase 7 §54).
    const [admin] = await tx
      .select({ id: platformAdmins.id })
      .from(platformAdmins)
      .where(and(eq(platformAdmins.userId, user.id), eq(platformAdmins.status, "active")));
    const now = new Date();
    const [session] = await tx
      .insert(sessions)
      .values({
        userId: user.id,
        tokenHash: sha256(token),
        userAgent: meta.userAgent?.slice(0, 200) ?? null,
        ip: meta.ip?.slice(0, 64) ?? null,
        reauthenticatedAt: now,
        expiresAt: new Date(now.getTime() + (admin ? ADMIN_SESSION_TTL_MS : SESSION_TTL_MS)),
      })
      .returning({ id: sessions.id, expiresAt: sessions.expiresAt });
    await writeAudit(tx, {
      shopId: null,
      actorUserId: user.id,
      action: "auth.login",
      entityType: "session",
      entityId: session?.id,
      requestId: meta.requestId,
    });
    return { token, expiresAt: session!.expiresAt, user };
  });
}

/** Resolves a session token to an actor, or null if missing, expired or revoked. */
export async function actorFromToken(db: Executor, token: string | undefined, requestId: string): Promise<Actor | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const [row] = await db
    .select({ session: sessions, user: users, adminRole: platformAdmins.role })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(platformAdmins, and(eq(platformAdmins.userId, users.id), eq(platformAdmins.status, "active")))
    .where(eq(sessions.tokenHash, sha256(token)))
    .limit(1);
  if (!row) return null;
  if (row.session.revokedAt || row.session.expiresAt.getTime() < Date.now()) return null;
  if (row.user.status !== "active") return null;
  return {
    userId: row.user.id,
    phone: row.user.phone,
    name: row.user.name,
    locale: row.user.locale,
    adminRole: row.adminRole ?? null,
    sessionId: row.session.id,
    requestId,
    sessionCreatedAt: row.session.createdAt,
    reauthenticatedAt: row.session.reauthenticatedAt,
    activeShopId: row.session.activeShopId,
  };
}

export async function logout(db: Executor, actor: Actor) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, actor.sessionId));
  await writeAudit(db, {
    shopId: null,
    actorUserId: actor.userId,
    action: "auth.logout",
    entityType: "session",
    entityId: actor.sessionId,
    requestId: actor.requestId,
  });
}

export async function setUserLocale(db: Executor, userId: string, locale: Locale) {
  await db.update(users).set({ locale, updatedAt: new Date() }).where(eq(users.id, userId));
}
