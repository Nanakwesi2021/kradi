import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { apiKeys, merchants, shops, staffMembers, users } from "../db/schema";
import { randomToken, sha256 } from "../secret";
import { AppError } from "../errors";
import { writeAudit } from "../domain/audit";
import type { Actor, MerchantContext, ShopSettings } from "./context";
import { requirePermission } from "./context";

/**
 * Merchant API keys (Phase 14, corrected in Phase 16).
 *
 * - A key belongs to ONE shop. It is never resolved to "some shop of the
 *   merchant": the shop is fixed when the key is created by that shop's owner.
 * - A key is honoured only on /api/v1 routes that declare a scope the key
 *   holds; session routes (portal, admin, organization) never accept keys.
 * - A key acts with the *manager* role at most, and only while its creator is
 *   still an active owner of that shop: removing the owner disables their keys.
 * - The plain key is shown once; only its SHA-256 is stored.
 */
export const API_SCOPES = ["customers:read", "customers:write", "payments:write", "sales:write"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

const KEY_RE = /^kr_live_[A-Za-z0-9_-]{32,64}$/;

export async function contextFromApiKey(db: Executor, token: string, requestId: string): Promise<{ actor: Actor; merchant: MerchantContext; keyId: string; scopes: string[] } | null> {
  if (!KEY_RE.test(token)) return null;
  const [row] = await db
    .select({ apiKey: apiKeys, creator: users, merchantStatus: merchants.status, shop: shops, ownerStatus: staffMembers.status })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.createdBy))
    .innerJoin(shops, eq(shops.id, apiKeys.shopId))
    .innerJoin(merchants, and(eq(merchants.id, shops.merchantId), eq(merchants.id, apiKeys.merchantId)))
    .innerJoin(staffMembers, and(eq(staffMembers.shopId, apiKeys.shopId), eq(staffMembers.userId, apiKeys.createdBy), eq(staffMembers.role, "owner")))
    .where(and(eq(apiKeys.keyHash, sha256(token)), eq(apiKeys.status, "active")))
    .limit(1);
  if (!row || row.ownerStatus !== "active") return null;
  if (row.apiKey.expiresAt && row.apiKey.expiresAt.getTime() <= Date.now()) return null;

  const actor: Actor = {
    userId: row.creator.id,
    phone: row.creator.phone,
    name: `API: ${row.apiKey.name}`,
    locale: row.creator.locale,
    adminRole: null, // keys never carry platform administration rights
    sessionId: row.apiKey.id, // the key id: ledger rows and audit trace back to the key
    requestId,
  };
  const m = row.merchantStatus;
  const shopStatus: ShopSettings["status"] = m === "active" ? row.shop.status : m === "restricted" ? (row.shop.status === "active" ? "restricted" : row.shop.status) : "suspended";
  const merchant: MerchantContext = {
    ...actor,
    role: "manager",
    staffName: actor.name!,
    shop: {
      id: row.shop.id,
      name: row.shop.name,
      merchantId: row.shop.merchantId,
      currency: "MAD",
      timezone: row.shop.timezone,
      defaultCreditLimitMinor: row.shop.defaultCreditLimitMinor,
      overdueAfterDays: row.shop.overdueAfterDays,
      allowOwnerOverLimit: row.shop.allowOwnerOverLimit,
      notifyCustomers: row.shop.notifyCustomers,
      maxTransactionMinor: row.shop.maxTransactionMinor,
      status: shopStatus,
      regionId: row.shop.regionId,
      isSandbox: row.shop.isSandbox,
    },
  };

  // last_used_at at most once a minute per key: no write amplification under load.
  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(apiKeys.id, row.apiKey.id), sql`(${apiKeys.lastUsedAt} is null or ${apiKeys.lastUsedAt} < now() - interval '1 minute')`));

  return { actor, merchant, keyId: row.apiKey.id, scopes: row.apiKey.scopes ?? [] };
}

export async function listApiKeys(db: Db, ctx: MerchantContext) {
  await requirePermission(db, ctx, "integrations.manage");
  return db
    .select({ id: apiKeys.id, name: apiKeys.name, keyPrefix: apiKeys.keyPrefix, scopes: apiKeys.scopes, status: apiKeys.status, lastUsedAt: apiKeys.lastUsedAt, expiresAt: apiKeys.expiresAt, createdAt: apiKeys.createdAt })
    .from(apiKeys)
    .where(eq(apiKeys.shopId, ctx.shop.id))
    .orderBy(desc(apiKeys.createdAt))
    .limit(100);
}

const MAX_ACTIVE_KEYS = 10;

export async function createApiKey(db: Db, ctx: MerchantContext, input: { name: string; scopes: ApiScope[]; expiresInDays?: number }) {
  await requirePermission(db, ctx, "integrations.manage");
  return db.transaction(async (tx) => {
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(apiKeys).where(and(eq(apiKeys.shopId, ctx.shop.id), eq(apiKeys.status, "active")));
    if ((n?.n ?? 0) >= MAX_ACTIVE_KEYS) throw new AppError("VALIDATION", { fields: { name: "too_many_keys" } });
    const key = `kr_live_${randomToken(32)}`;
    const [row] = await tx
      .insert(apiKeys)
      .values({
        merchantId: ctx.shop.merchantId,
        shopId: ctx.shop.id,
        name: input.name,
        keyPrefix: key.slice(0, 12),
        keyHash: sha256(key),
        scopes: [...new Set(input.scopes)],
        createdBy: ctx.userId,
        expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
      })
      .returning({ id: apiKeys.id, keyPrefix: apiKeys.keyPrefix });
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "integration.api_key_created", entityType: "api_key", entityId: row!.id, requestId: ctx.requestId, metadata: { scopes: input.scopes, prefix: row!.keyPrefix } });
    // The plain key leaves the server once, in this response.
    return { id: row!.id, key, keyPrefix: row!.keyPrefix };
  });
}

export async function revokeApiKey(db: Db, ctx: MerchantContext, keyId: string) {
  await requirePermission(db, ctx, "integrations.manage");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(apiKeys)
      .set({ status: "revoked", revokedAt: new Date(), revokedBy: ctx.userId })
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.shopId, ctx.shop.id), eq(apiKeys.status, "active")))
      .returning({ id: apiKeys.id });
    if (!row) throw new AppError("NOT_FOUND");
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "integration.api_key_revoked", entityType: "api_key", entityId: keyId, requestId: ctx.requestId });
    return { id: keyId, status: "revoked" as const };
  });
}
