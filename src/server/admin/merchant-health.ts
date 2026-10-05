import "server-only";
import { and, count, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { ledgerTransactions, merchants, shops, supportCases, syncOperations } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "./core";
import { getMerchantActivation } from "../analytics/activation";

export type MerchantHealthStatus = "healthy" | "attention_needed" | "at_risk";

export interface MerchantHealthSummary {
  merchantId: string;
  shopId: string;
  shopName: string;
  businessName: string;
  status: string;
  health: MerchantHealthStatus;
  activationScore: number;
  lastActivityAt: Date | null;
  lastSyncAt: Date | null;
  pendingSyncCount: number;
  openSupportCases: number;
  unresolvedDisputes: number;
  recentReversalCount: number;
  signals: string[];
}

/**
 * Derives operational health indicators for a merchant (§16).
 * Protects merchant privacy while giving support staff clear indicators.
 */
export async function getMerchantHealth(db: Db, actor: Actor, shopId: string): Promise<MerchantHealthSummary> {
  requireAdminPermission(actor, "merchant.view");

  const [shop] = await db
    .select({
      id: shops.id,
      name: shops.name,
      merchantId: shops.merchantId,
      businessName: merchants.businessName,
      status: merchants.status,
    })
    .from(shops)
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(eq(shops.id, shopId))
    .limit(1);

  if (!shop) throw new AppError("NOT_FOUND", { reason: "shop_not_found" });

  const activation = await getMerchantActivation(db, shopId);

  // Last transaction activity
  const [latestTx] = await db
    .select({ createdAt: ledgerTransactions.createdAt })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.shopId, shopId))
    .orderBy(desc(ledgerTransactions.createdAt))
    .limit(1);

  // Last successful sync
  const [latestSync] = await db
    .select({ lastReceivedAt: syncOperations.lastReceivedAt })
    .from(syncOperations)
    .where(and(eq(syncOperations.shopId, shopId), eq(syncOperations.status, "applied")))
    .orderBy(desc(syncOperations.lastReceivedAt))
    .limit(1);

  // Failed sync operations needing review
  const [pendingSync] = await db
    .select({ val: count() })
    .from(syncOperations)
    .where(and(eq(syncOperations.shopId, shopId), eq(syncOperations.status, "rejected")));

  // Unresolved support cases
  const [cases] = await db
    .select({ val: count() })
    .from(supportCases)
    .where(and(eq(supportCases.shopId, shopId), eq(supportCases.status, "open")));

  // Recent reversals (last 7 days)
  const [reversals] = await db
    .select({ val: count() })
    .from(ledgerTransactions)
    .where(
      and(
        eq(ledgerTransactions.shopId, shopId),
        eq(ledgerTransactions.type, "reversal"),
        sql`${ledgerTransactions.createdAt} > now() - interval '7 days'`,
      ),
    );

  const signals: string[] = [];
  let health: MerchantHealthStatus = "healthy";

  if (activation.completionPercentage < 50) {
    signals.push("onboarding_incomplete");
    health = "attention_needed";
  }

  const pendingOps = pendingSync?.val ?? 0;
  if (pendingOps > 10) {
    signals.push("high_pending_sync_queue");
    health = "at_risk";
  }

  const openCases = cases?.val ?? 0;
  if (openCases > 0) {
    signals.push("has_open_support_cases");
    if (openCases >= 3) health = "at_risk";
    else if (health === "healthy") health = "attention_needed";
  }

  const revCount = reversals?.val ?? 0;
  if (revCount >= 3) {
    signals.push("elevated_reversal_frequency");
    if (health === "healthy") health = "attention_needed";
  }

  return {
    merchantId: shop.merchantId,
    shopId: shop.id,
    shopName: shop.name,
    businessName: shop.businessName,
    status: shop.status,
    health,
    activationScore: activation.completionPercentage,
    lastActivityAt: latestTx?.createdAt ?? null,
    lastSyncAt: latestSync?.lastReceivedAt ?? null,
    pendingSyncCount: pendingOps,
    openSupportCases: openCases,
    unresolvedDisputes: 0,
    recentReversalCount: revCount,
    signals,
  };
}
