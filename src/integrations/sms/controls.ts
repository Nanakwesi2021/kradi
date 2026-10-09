import "server-only";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Executor } from "@/server/db/client";
import { rateLimits } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";

/**
 * SMS Cost, Abuse and Volume Controls (Phase 24 §5, §6, §12).
 */

export const OTP_COOLDOWN_SECONDS = 60;
export const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_PER_PHONE_10MIN = 3;
export const OTP_PER_PHONE_DAY = 10;
export const OTP_PER_IP_10MIN = 10;
export const DEFAULT_DAILY_SMS_BUDGET = 500; // Safety cap against runaway loops in staging/pilot

const MINUTE = 60_000;

/** Sliding-window counter in rate_limits; returns true when the bucket is full. */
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

/**
 * Enforces per-phone and per-IP rate limits with a strict 60-second resend cooldown.
 */
export async function checkAndRecordOtpRateLimits(
  db: Executor,
  phone: string,
  ip?: string | null,
): Promise<{ allowed: boolean; cooldownLeftSeconds?: number }> {
  // 1. Check emergency kill-switch first
  if (isSmsKillSwitchActive()) {
    throw new AppError("SMS_UNAVAILABLE");
  }

  // 2. Check 60-second cooldown per phone
  const inCooldown = await hitRateLimit(db, `otp:cooldown:${phone}`, 1, OTP_COOLDOWN_SECONDS * 1000);
  if (inCooldown) {
    throw new AppError("RATE_LIMITED", { reason: "cooldown_active", cooldownSeconds: OTP_COOLDOWN_SECONDS });
  }

  // 3. Check 10-minute and 24-hour phone quotas
  const phone10m = await hitRateLimit(db, `otp:10m:${phone}`, OTP_PER_PHONE_10MIN, 10 * MINUTE);
  const phoneDay = await hitRateLimit(db, `otp:day:${phone}`, OTP_PER_PHONE_DAY, 24 * 60 * MINUTE);
  if (phone10m || phoneDay) {
    throw new AppError("RATE_LIMITED", { reason: "phone_quota_exceeded" });
  }

  // 4. Check IP rate limit (if provided)
  if (ip && ip.trim().length > 0) {
    const cleanIp = ip.split(",")[0]!.trim();
    const ipQuota = await hitRateLimit(db, `otp:ip:10m:${cleanIp}`, OTP_PER_IP_10MIN, 10 * MINUTE);
    if (ipQuota) {
      log.warn("sms.abuse.ip_rate_limited", { ip: cleanIp });
      throw new AppError("RATE_LIMITED", { reason: "ip_quota_exceeded" });
    }
  }

  return { allowed: true };
}

/**
 * Checks whether emergency provider kill-switch is active.
 * Controlled via environment variables:
 * - `SMS_KILL_SWITCH=true`
 * - `SMS_ENABLED=false`
 */
export function isSmsKillSwitchActive(): boolean {
  if (process.env.SMS_KILL_SWITCH === "true") return true;
  if (process.env.SMS_ENABLED === "false") return true;
  return false;
}

/**
 * Global outbound volume tracker per calendar day (UTC).
 * Prevents catastrophic billing loops in testing and staging.
 */
export async function checkDailyOutboundVolume(db: Executor, maxDaily = DEFAULT_DAILY_SMS_BUDGET): Promise<boolean> {
  const dayKey = new Date().toISOString().slice(0, 10);
  const bucket = `sms:volume:${dayKey}`;
  const exceeded = await hitRateLimit(db, bucket, maxDaily, 24 * 60 * MINUTE);
  if (exceeded) {
    log.error("sms.budget.daily_limit_exceeded", { dayKey, maxDaily });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- SMS Segment Calculator

// GSM 7-bit default alphabet + extension table
const GSM_7_REGEX = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1bÆæßÉ !"#¤%&'()*+,\-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà|^€{}[~\]\\]*$/;

export interface SegmentAnalysis {
  encoding: "GSM-7" | "UCS-2";
  charCount: number;
  segments: number;
  remainingInSegment: number;
}

/**
 * Calculates character encoding and segment breakdown according to 3GPP TS 23.038 standards:
 * - GSM-7: 160 chars per single message, 153 chars per segment in concatenated message.
 * - UCS-2 (Arabic / Unicode): 70 chars per single message, 67 chars per segment in concatenated message.
 */
export function calculateSmsSegments(body: string): SegmentAnalysis {
  const isGsm7 = GSM_7_REGEX.test(body);
  const charCount = body.length;

  if (isGsm7) {
    if (charCount <= 160) {
      return { encoding: "GSM-7", charCount, segments: charCount === 0 ? 0 : 1, remainingInSegment: 160 - charCount };
    }
    const segments = Math.ceil(charCount / 153);
    const remainingInSegment = segments * 153 - charCount;
    return { encoding: "GSM-7", charCount, segments, remainingInSegment };
  } else {
    // UCS-2 (used for Arabic, Darija in Arabic script, emojis, special characters)
    if (charCount <= 70) {
      return { encoding: "UCS-2", charCount, segments: charCount === 0 ? 0 : 1, remainingInSegment: 70 - charCount };
    }
    const segments = Math.ceil(charCount / 67);
    const remainingInSegment = segments * 67 - charCount;
    return { encoding: "UCS-2", charCount, segments, remainingInSegment };
  }
}
