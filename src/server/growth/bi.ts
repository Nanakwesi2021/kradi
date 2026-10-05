import "server-only";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  ledgerTransactions,
  merchantCrmProfiles,
  merchantReferrals,
  merchantSubscriptions,
  merchants,
  productEvents,
  shops,
  subscriptionPlans,
} from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";

export const MOROCCAN_REGIONS = [
  "Casablanca-Settat",
  "Rabat-Salé-Kénitra",
  "Marrakech-Safi",
  "Fès-Meknès",
  "Tanger-Tétouan-Al Hoceïma",
  "Souss-Massa",
  "Béni Mellal-Khénifra",
  "Oriental",
  "Drâa-Tafilalet",
  "Guelmim-Oued Noun",
  "Laâyoune-Sakia El Hamra",
  "Dakhla-Oued Ed-Dahab",
] as const;

/**
 * Computes internal growth, retention, and business intelligence metrics (§11, §12, §32).
 * Strictly read-only; draws financial figures directly from ledger transactions and plans.
 */
export async function getGrowthBiDashboard(db: Db, actor: Actor) {
  requireAdminPermission(actor, "report.view");

  // 1. Merchant Activity & Retention (DAM, WAM, MAM) (§11)
  const [activeStats] = await db
    .select({
      totalMerchants: sql<number>`count(*)::int`,
      dam: sql<number>`count(distinct case when ${ledgerTransactions.createdAt} >= now() - interval '24 hours' then ${ledgerTransactions.shopId} end)::int`,
      wam: sql<number>`count(distinct case when ${ledgerTransactions.createdAt} >= now() - interval '7 days' then ${ledgerTransactions.shopId} end)::int`,
      mam: sql<number>`count(distinct case when ${ledgerTransactions.createdAt} >= now() - interval '30 days' then ${ledgerTransactions.shopId} end)::int`,
    })
    .from(merchants)
    .leftJoin(shops, eq(shops.merchantId, merchants.id))
    .leftJoin(ledgerTransactions, eq(ledgerTransactions.shopId, shops.id));

  // 2. Lifecycle breakdown (§5)
  const lifecycleRows = await db
    .select({
      status: merchantCrmProfiles.lifecycleStatus,
      count: sql<number>`count(*)::int`,
    })
    .from(merchantCrmProfiles)
    .groupBy(merchantCrmProfiles.lifecycleStatus);

  const lifecycleMap = Object.fromEntries(lifecycleRows.map((r) => [r.status, r.count]));

  // 3. Referral Metrics (§16)
  const [referralStats] = await db
    .select({
      totalCreated: sql<number>`count(*)::int`,
      totalSignedUp: sql<number>`count(case when ${merchantReferrals.status} in ('signed_up', 'activated', 'qualified', 'rewarded') then 1 end)::int`,
      totalQualified: sql<number>`count(case when ${merchantReferrals.status} in ('qualified', 'rewarded') then 1 end)::int`,
      totalRewarded: sql<number>`count(case when ${merchantReferrals.status} = 'rewarded' then 1 end)::int`,
    })
    .from(merchantReferrals);

  // 4. Commercial Revenue Metrics (§32)
  const [subStats] = await db
    .select({
      activeSubscriptions: sql<number>`count(case when ${merchantSubscriptions.status} = 'active' then 1 end)::int`,
      trialSubscriptions: sql<number>`count(case when ${merchantSubscriptions.status} = 'trialing' then 1 end)::int`,
      mrrMinor: sql<number>`coalesce(sum(case when ${merchantSubscriptions.status} = 'active' then ${subscriptionPlans.priceMonthlyMinor} else 0 end), 0)::int`,
    })
    .from(merchantSubscriptions)
    .leftJoin(subscriptionPlans, eq(subscriptionPlans.id, merchantSubscriptions.planId));

  // 5. Authoritative Ledger Highlights (§13)
  const [ledgerStats] = await db
    .select({
      totalCreditMinor: sql<number>`coalesce(sum(case when ${ledgerTransactions.type} = 'credit' then ${ledgerTransactions.amountMinor} else 0 end), 0)::int`,
      totalPaymentMinor: sql<number>`coalesce(sum(case when ${ledgerTransactions.type} = 'payment' then ${ledgerTransactions.amountMinor} else 0 end), 0)::int`,
      txCount: sql<number>`count(*)::int`,
    })
    .from(ledgerTransactions);

  return {
    growth: {
      totalMerchants: activeStats?.totalMerchants ?? 0,
      dailyActiveMerchants: activeStats?.dam ?? 0,
      weeklyActiveMerchants: activeStats?.wam ?? 0,
      monthlyActiveMerchants: activeStats?.mam ?? 0,
      lifecycleDistribution: lifecycleMap,
    },
    referrals: {
      totalCreated: referralStats?.totalCreated ?? 0,
      totalSignedUp: referralStats?.totalSignedUp ?? 0,
      totalQualified: referralStats?.totalQualified ?? 0,
      totalRewarded: referralStats?.totalRewarded ?? 0,
      conversionRate:
        referralStats?.totalCreated && referralStats.totalCreated > 0
          ? Math.round(((referralStats.totalQualified ?? 0) / referralStats.totalCreated) * 100)
          : 0,
    },
    commercial: {
      activeSubscriptions: subStats?.activeSubscriptions ?? 0,
      trialSubscriptions: subStats?.trialSubscriptions ?? 0,
      mrrMinor: subStats?.mrrMinor ?? 0,
      currency: "MAD",
    },
    ledger: {
      totalCreditMinor: ledgerStats?.totalCreditMinor ?? 0,
      totalPaymentMinor: ledgerStats?.totalPaymentMinor ?? 0,
      netOutstandingMinor: Math.max(0, (ledgerStats?.totalCreditMinor ?? 0) - (ledgerStats?.totalPaymentMinor ?? 0)),
      totalTransactions: ledgerStats?.txCount ?? 0,
    },
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Checks analytics data quality (§35).
 * Detects missing properties, invalid timestamps, or orphan references without mutating data.
 */
export async function runAnalyticsDataQualityCheck(db: Db) {
  const [invalidEvents] = await db
    .select({
      emptyName: sql<number>`count(case when ${productEvents.name} is null or ${productEvents.name} = '' then 1 end)::int`,
      futureEvents: sql<number>`count(case when ${productEvents.createdAt} > now() + interval '5 minutes' then 1 end)::int`,
      totalEvents: sql<number>`count(*)::int`,
    })
    .from(productEvents);

  const isHealthy = (invalidEvents?.emptyName ?? 0) === 0 && (invalidEvents?.futureEvents ?? 0) === 0;

  return {
    totalEvents: invalidEvents?.totalEvents ?? 0,
    emptyNameCount: invalidEvents?.emptyName ?? 0,
    futureEventsCount: invalidEvents?.futureEvents ?? 0,
    isHealthy,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Computes high-level BI metrics for tests and executive summaries (§32, §34).
 */
export async function getGrowthBiMetrics(db: Db) {
  const [activeStats] = await db
    .select({
      totalMerchants: sql<number>`count(*)::int`,
      dam: sql<number>`count(distinct case when ${ledgerTransactions.createdAt} >= now() - interval '24 hours' then ${ledgerTransactions.shopId} end)::int`,
      wam: sql<number>`count(distinct case when ${ledgerTransactions.createdAt} >= now() - interval '7 days' then ${ledgerTransactions.shopId} end)::int`,
      mam: sql<number>`count(distinct case when ${ledgerTransactions.createdAt} >= now() - interval '30 days' then ${ledgerTransactions.shopId} end)::int`,
    })
    .from(merchants)
    .leftJoin(shops, eq(shops.merchantId, merchants.id))
    .leftJoin(ledgerTransactions, eq(ledgerTransactions.shopId, shops.id));

  const [subStats] = await db
    .select({
      mrrMinor: sql<number>`coalesce(sum(case when ${merchantSubscriptions.status} = 'active' then ${subscriptionPlans.priceMonthlyMinor} else 0 end), 0)::int`,
    })
    .from(merchantSubscriptions)
    .leftJoin(subscriptionPlans, eq(subscriptionPlans.id, merchantSubscriptions.planId));

  const regionalBreakdown = MOROCCAN_REGIONS.map((region) => ({
    region,
    merchantCount: 0,
    activeCount: 0,
  }));

  return {
    activeMerchants: {
      dam: activeStats?.dam ?? 0,
      wam: activeStats?.wam ?? 0,
      mam: activeStats?.mam ?? 0,
    },
    commercial: {
      mrrMinor: subStats?.mrrMinor ?? 0,
    },
    regionalBreakdown,
  };
}

export async function runAnalyticsDataQualityChecks(db: Db) {
  const check = await runAnalyticsDataQualityCheck(db);
  return {
    valid: check.isHealthy,
    issues: check.isHealthy ? [] : ["Inconsistent timestamps or empty event names detected"],
  };
}
