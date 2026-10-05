import "server-only";
import { requireFlag } from "../admin/flags";
import { and, eq, isNull, lt } from "drizzle-orm";
import type { Db } from "../db/client";
import { qrTokens } from "../db/schema";
import { AppError } from "../errors";
import { randomToken, sha256 } from "../secret";
import { requirePermission, type Actor, type MerchantContext } from "../auth/context";
import { writeAudit } from "./audit";
import { getAccount } from "./customers";
import { requireOwnAccount } from "./portal";
import { hitRateLimit } from "../auth/service";
import { track } from "./analytics";

/** Scans per merchant user per minute. Tokens are 192-bit random, so this guards abuse, not guessing. */
const QR_RESOLVES_PER_MINUTE = 30;

const QR_PREFIX = "kredi:c:";
export const QR_TTL_MS = 5 * 60 * 1000;

/**
 * Customer identification QR. The payload is an opaque random token
 * ("kredi:c:<token>"); only its hash is stored. It carries no balance, limit,
 * name or phone, expires after 5 minutes, resolves once (a photo of it is
 * useless afterwards) and only for the shop that owns the account.
 */
export async function issueCustomerQr(db: Db, actor: Actor, accountId: string) {
  const account = await requireOwnAccount(db, actor, accountId);
  await requireFlag(db, "customer_qr", account.shopId);
  const token = randomToken(24);
  const expiresAt = new Date(Date.now() + QR_TTL_MS);
  await db.transaction(async (tx) => {
    await tx.delete(qrTokens).where(and(eq(qrTokens.accountId, account.id), lt(qrTokens.expiresAt, new Date())));
    await tx.insert(qrTokens).values({ tokenHash: sha256(token), kind: "customer", accountId: account.id, shopId: account.shopId, expiresAt });
    await writeAudit(tx, {
      shopId: account.shopId,
      actorUserId: actor.userId,
      action: "qr.issued",
      entityType: "customer_account",
      entityId: account.id,
      requestId: actor.requestId,
    });
  });
  return { payload: `${QR_PREFIX}${token}`, expiresAt: expiresAt.toISOString() };
}

export async function resolveCustomerQr(db: Db, ctx: MerchantContext, payload: string) {
  await requirePermission(db, ctx, "qr.scan");
  await requireFlag(db, "customer_qr", ctx.shop.id);
  const token = payload.startsWith(QR_PREFIX) ? payload.slice(QR_PREFIX.length) : null;
  const reject = async (code: "QR_INVALID" | "QR_EXPIRED" | "QR_USED" | "RATE_LIMITED") => {
    await writeAudit(db, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "qr.rejected",
      entityType: "qr_token",
      requestId: ctx.requestId,
      metadata: { code },
    });
    await track(db, "qr_scan_failed", ctx, { code: code.toLowerCase() });
    throw new AppError(code);
  };
  if (await hitRateLimit(db, `qr:${ctx.userId}`, QR_RESOLVES_PER_MINUTE, 60_000)) return reject("RATE_LIMITED");
  if (!token || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return reject("QR_INVALID");
  const [row] = await db.select().from(qrTokens).where(eq(qrTokens.tokenHash, sha256(token))).limit(1);
  // Another shop's QR looks exactly like an unknown QR: no cross-tenant oracle.
  if (!row || row.shopId !== ctx.shop.id) return reject("QR_INVALID");
  if (row.expiresAt.getTime() < Date.now()) return reject("QR_EXPIRED");
  // Consume atomically: of two simultaneous scans, exactly one wins.
  const [consumed] = await db
    .update(qrTokens)
    .set({ consumedAt: new Date() })
    .where(and(eq(qrTokens.id, row.id), isNull(qrTokens.consumedAt)))
    .returning({ id: qrTokens.id });
  if (!consumed) return reject("QR_USED");
  await writeAudit(db, {
    shopId: ctx.shop.id,
    actorUserId: ctx.userId,
    action: "qr.resolved",
    entityType: "customer_account",
    entityId: row.accountId,
    requestId: ctx.requestId,
  });
  await track(db, "qr_scan_completed", ctx);
  return getAccount(db, ctx, row.accountId);
}
