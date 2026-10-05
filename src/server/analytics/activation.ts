import "server-only";
import { and, count, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { customerAccounts, ledgerTransactions, merchants, shops, syncOperations } from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";

export interface MerchantActivationStatus {
  merchantId: string;
  shopId: string;
  shopName: string;
  milestones: {
    accountCreated: boolean;
    shopConfigured: boolean;
    firstCustomerCreated: boolean;
    firstCreditPosted: boolean;
    firstPaymentPosted: boolean;
    firstSuccessfulSync: boolean;
  };
  completionPercentage: number;
  isFullyActivated: boolean;
  activatedAt?: Date | null;
}

/**
 * Evaluates activation status for a specific merchant shop (§8).
 * A merchant is fully activated only when all 6 operational milestones are achieved.
 */
export async function getMerchantActivation(db: Db, shopId: string): Promise<MerchantActivationStatus> {
  const [shop] = await db
    .select({
      shopId: shops.id,
      shopName: shops.name,
      merchantId: shops.merchantId,
      createdAt: shops.createdAt,
    })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);

  if (!shop) throw new Error("Shop not found");

  const [customerCount] = await db
    .select({ val: count() })
    .from(customerAccounts)
    .where(eq(customerAccounts.shopId, shopId));

  const [creditCount] = await db
    .select({ val: count() })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, shopId), eq(ledgerTransactions.type, "credit")));

  const [paymentCount] = await db
    .select({ val: count() })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, shopId), eq(ledgerTransactions.type, "payment")));

  const [syncCount] = await db
    .select({ val: count() })
    .from(syncOperations)
    .where(and(eq(syncOperations.shopId, shopId), eq(syncOperations.status, "applied")));

  const milestones = {
    accountCreated: true,
    shopConfigured: Boolean(shop.shopName && shop.shopName.length > 0),
    firstCustomerCreated: (customerCount?.val ?? 0) > 0,
    firstCreditPosted: (creditCount?.val ?? 0) > 0,
    firstPaymentPosted: (paymentCount?.val ?? 0) > 0,
    firstSuccessfulSync: (syncCount?.val ?? 0) > 0,
  };

  const completed = Object.values(milestones).filter(Boolean).length;
  const isFullyActivated = completed === 6;

  return {
    merchantId: shop.merchantId,
    shopId: shop.shopId,
    shopName: shop.shopName,
    milestones,
    completionPercentage: Math.round((completed / 6) * 100),
    isFullyActivated,
  };
}

export interface FunnelMetrics {
  totalMerchants: number;
  withShop: number;
  withCustomer: number;
  withCredit: number;
  withPayment: number;
  fullyActivated: number;
  conversionRates: {
    signupToShop: number;
    shopToCustomer: number;
    customerToCredit: number;
    creditToPayment: number;
    overallActivation: number;
  };
}

/**
 * Calculates core merchant funnel conversion rates (§11).
 */
export async function getMerchantFunnel(db: Db, actor: Actor): Promise<FunnelMetrics> {
  requireAdminPermission(actor, "report.view");

  const [mCount] = await db.select({ val: count() }).from(merchants);
  const totalMerchants = mCount?.val ?? 0;

  const [sCount] = await db.select({ val: count() }).from(shops);
  const withShop = sCount?.val ?? 0;

  const [cCount] = await db
    .select({ val: sql<number>`count(distinct ${customerAccounts.shopId})::int` })
    .from(customerAccounts);
  const withCustomer = cCount?.val ?? 0;

  const [txCredit] = await db
    .select({ val: sql<number>`count(distinct ${ledgerTransactions.shopId})::int` })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.type, "credit"));
  const withCredit = txCredit?.val ?? 0;

  const [txPayment] = await db
    .select({ val: sql<number>`count(distinct ${ledgerTransactions.shopId})::int` })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.type, "payment"));
  const withPayment = txPayment?.val ?? 0;

  // Fully activated: shops that have posted credit, payment, and have a customer
  const [activated] = await db
    .select({
      val: sql<number>`count(distinct ${shops.id})::int`,
    })
    .from(shops)
    .innerJoin(customerAccounts, eq(customerAccounts.shopId, shops.id))
    .where(
      and(
        sql`exists (select 1 from ledger_transactions lt where lt.shop_id = ${shops.id} and lt.type = 'credit')`,
        sql`exists (select 1 from ledger_transactions lt where lt.shop_id = ${shops.id} and lt.type = 'payment')`,
      ),
    );
  const fullyActivated = activated?.val ?? 0;

  const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 100) : 0);

  return {
    totalMerchants,
    withShop,
    withCustomer,
    withCredit,
    withPayment,
    fullyActivated,
    conversionRates: {
      signupToShop: pct(withShop, totalMerchants),
      shopToCustomer: pct(withCustomer, withShop),
      customerToCredit: pct(withCredit, withCustomer),
      creditToPayment: pct(withPayment, withCredit),
      overallActivation: pct(fullyActivated, totalMerchants),
    },
  };
}

export interface AuthoritativeFinancialMetrics {
  totalCreditMinor: number;
  totalPaymentsMinor: number;
  outstandingBalanceMinor: number;
  activeAccountsCount: number;
  totalTransactionsCount: number;
  reversalCount: number;
}

/**
 * Authoritative financial metrics calculated exclusively from ledger transactions (§13).
 * Never derived from client analytics events.
 */
export async function getAuthoritativeFinancialMetrics(db: Db, actor: Actor, shopId?: string | null): Promise<AuthoritativeFinancialMetrics> {
  requireAdminPermission(actor, "report.view");

  const whereShop = shopId ? eq(ledgerTransactions.shopId, shopId) : undefined;

  const [summary] = await db
    .select({
      totalCredits: sql<number>`coalesce(sum(case when ${ledgerTransactions.type} = 'credit' then ${ledgerTransactions.amountMinor} else 0 end), 0)::bigint`,
      totalPayments: sql<number>`coalesce(sum(case when ${ledgerTransactions.type} = 'payment' then ${ledgerTransactions.amountMinor} else 0 end), 0)::bigint`,
      reversals: sql<number>`coalesce(sum(case when ${ledgerTransactions.type} = 'reversal' then 1 else 0 end), 0)::int`,
      txCount: count(),
    })
    .from(ledgerTransactions)
    .where(whereShop);

  const accWhere = shopId ? eq(customerAccounts.shopId, shopId) : undefined;
  const [balanceSummary] = await db
    .select({
      totalBalance: sql<number>`coalesce(sum(${customerAccounts.balanceMinor}), 0)::bigint`,
      accountCount: count(),
    })
    .from(customerAccounts)
    .where(accWhere);

  return {
    totalCreditMinor: Number(summary?.totalCredits ?? 0),
    totalPaymentsMinor: Number(summary?.totalPayments ?? 0),
    outstandingBalanceMinor: Number(balanceSummary?.totalBalance ?? 0),
    activeAccountsCount: Number(balanceSummary?.accountCount ?? 0),
    totalTransactionsCount: Number(summary?.txCount ?? 0),
    reversalCount: Number(summary?.reversals ?? 0),
  };
}
