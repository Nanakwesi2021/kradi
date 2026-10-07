import "server-only";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  marketplaceCommissions,
  marketplaceOrders,
  marketplaceProviders,
} from "../db/schema";

export const CURRENT_COMMISSION_RULE_VERSION = "v1";

/**
 * Calculates marketplace commission for an order in a strictly reproducible,
 * versioned manner.
 *
 * Invariant: Never mutates Domain A ledger directly.
 * Instead, creates a historical audit record in marketplaceCommissions
 * with ruleVersion, rateBp, and fee calculation.
 */
export async function calculateAndRecordCommission(
  db: Db,
  orderId: string
) {
  const [order] = await db
    .select()
    .from(marketplaceOrders)
    .where(eq(marketplaceOrders.id, orderId))
    .limit(1);

  if (!order) return null;

  // Check if commission already recorded for this order
  const [existing] = await db
    .select()
    .from(marketplaceCommissions)
    .where(eq(marketplaceCommissions.orderId, order.id))
    .limit(1);

  if (existing) return existing;

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, order.providerId))
    .limit(1);

  // Rate in basis points (1% = 100 bp). Default is 200 bp (2.0%) or provider specific
  const rateBp = provider?.commissionRateBp ?? 200;

  // commission = floor((totalMinor * rateBp) / 10000)
  const commissionAmountMinor = Math.floor((order.totalMinor * rateBp) / 10000);

  const [record] = await db
    .insert(marketplaceCommissions)
    .values({
      orderId: order.id,
      providerId: order.providerId,
      ruleVersion: CURRENT_COMMISSION_RULE_VERSION,
      rateBp,
      orderAmountMinor: order.totalMinor,
      commissionAmountMinor,
      status: "pending",
      createdAt: new Date(),
    })
    .returning();

  return record;
}
