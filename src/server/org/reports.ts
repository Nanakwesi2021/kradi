import "server-only";
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../db/client";
import { auditLogs, customerAccounts, ledgerTransactions, regions, shops, staffMembers, supportCases, users } from "../db/schema";
import { AppError } from "../errors";
import { limitsFor, usage } from "./entitlements";
import { requireOrgPermission, shopIdsInScope, scopedShops, type OrgContext } from "./scope";

/**
 * Organization / region / shop reporting (Phase 13 §23–§24, §31–§32).
 * Every money figure is a query on `ledger_transactions` (posted, not
 * reversed — same definition as docs/financial-metrics.md) or on
 * `customer_accounts.balance_minor` (kept equal to the ledger by the ledger
 * service). Region and organization totals are sums of the per-shop rows
 * returned, so they reconcile by construction; a test also checks them
 * against direct SQL. No customer-level data is returned.
 */
const DAY = 86_400_000;
export type Period = "today" | "7d" | "30d";

export async function orgReport(db: Db, ctx: OrgContext, q: { period?: Period; regionId?: string; shopId?: string; now?: Date } = {}) {
  await requireOrgPermission(db, ctx, "org.reports");
  const now = q.now ?? new Date();
  const period = q.period ?? "7d";
  const ids = await shopIdsInScope(db, ctx, { regionId: q.regionId, shopId: q.shopId });
  const idSet = new Set(ids);
  const shopRows = (await scopedShops(db, ctx)).filter((s) => idSet.has(s.id));
  const regionRows = await db.select({ id: regions.id, name: regions.name }).from(regions).where(eq(regions.merchantId, ctx.merchantId));
  if (!ids.length) return { period, shops: [], regions: [], totals: emptyTotals(), generatedAt: now.toISOString() };

  const days = period === "today" ? 0 : period === "7d" ? 6 : 29;
  // Period start in each shop's own time zone.
  const since = sql`(date_trunc('day', ${now.toISOString()}::timestamptz at time zone ${shops.timezone}) - make_interval(days => ${days})) at time zone ${shops.timezone}`;
  // One anti-join instead of a correlated subquery per aggregate: `reverses_transaction_id` is unique,
  // so the left join never duplicates a row, and `r.id is null` means "not reversed".
  const r = alias(ledgerTransactions, "r");
  const notReversed = sql`${r.id} is null`;
  const [ledger, balances, active, staff, cases] = await Promise.all([
    db
      .select({
        shopId: ledgerTransactions.shopId,
        creditMinor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'credit' and ${notReversed}), 0)`,
        credits: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'credit' and ${notReversed})::int`,
        paymentsMinor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed}), 0)`,
        payments: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed})::int`,
        reversals: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'reversal')::int`,
      })
      .from(ledgerTransactions)
      .innerJoin(shops, eq(shops.id, ledgerTransactions.shopId))
      .leftJoin(r, eq(r.reversesTransactionId, ledgerTransactions.id))
      .where(and(inArray(ledgerTransactions.shopId, ids), gte(ledgerTransactions.createdAt, since), sql`${ledgerTransactions.createdAt} <= ${now.toISOString()}::timestamptz`))
      .groupBy(ledgerTransactions.shopId),
    db
      .select({
        shopId: customerAccounts.shopId,
        outstandingMinor: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}), 0)`,
        customersOwing: sql<number>`count(*) filter (where ${customerAccounts.balanceMinor} > 0)::int`,
        customers: sql<number>`count(*)::int`,
      })
      .from(customerAccounts)
      .where(inArray(customerAccounts.shopId, ids))
      .groupBy(customerAccounts.shopId),
    db
      .select({ shopId: customerAccounts.shopId, n: sql<number>`count(*)::int` })
      .from(customerAccounts)
      .where(and(inArray(customerAccounts.shopId, ids), gte(customerAccounts.lastActivityAt, new Date(now.getTime() - 30 * DAY))))
      .groupBy(customerAccounts.shopId),
    db
      .select({ shopId: staffMembers.shopId, active: sql<number>`count(*) filter (where ${staffMembers.status} = 'active')::int` })
      .from(staffMembers)
      .where(inArray(staffMembers.shopId, ids))
      .groupBy(staffMembers.shopId),
    db
      .select({ shopId: supportCases.shopId, open: sql<number>`count(*) filter (where ${supportCases.status} not in ('resolved','closed'))::int` })
      .from(supportCases)
      .where(inArray(supportCases.shopId, ids))
      .groupBy(supportCases.shopId),
  ]);
  const by = <T extends { shopId: string | null }>(rows: T[]) => new Map(rows.map((x) => [x.shopId!, x]));
  const L = by(ledger), B = by(balances), A = by(active), S = by(staff), C = by(cases);
  const perShop = shopRows.map((s): Row => {
    const l = L.get(s.id);
    const b = B.get(s.id);
    return {
      shopId: s.id,
      name: s.name,
      regionId: s.regionId,
      status: s.status,
      creditMinor: Number(l?.creditMinor ?? 0),
      credits: l?.credits ?? 0,
      paymentsMinor: Number(l?.paymentsMinor ?? 0),
      payments: l?.payments ?? 0,
      reversals: l?.reversals ?? 0,
      outstandingMinor: Number(b?.outstandingMinor ?? 0),
      customersOwing: b?.customersOwing ?? 0,
      customers: b?.customers ?? 0,
      activeCustomers30d: A.get(s.id)?.n ?? 0,
      activeStaff: S.get(s.id)?.active ?? 0,
      openSupportCases: C.get(s.id)?.open ?? 0,
      // Shop health (factual): no transaction in the period while customers exist.
      quiet: (l?.credits ?? 0) + (l?.payments ?? 0) === 0 && (b?.customers ?? 0) > 0,
    };
  });
  const regionTotals = [...regionRows, { id: null as string | null, name: null as string | null }]
    .map((rg) => ({ regionId: rg.id, name: rg.name, ...sum(perShop.filter((s) => s.regionId === rg.id)) }))
    // Named regions are always listed (an empty one is still part of the structure); "no region" only when used.
    .filter((x) => x.regionId !== null || x.shops > 0)
    // A regional manager sees only their own region.
    .filter((x) => ctx.role !== "regional_manager" || x.regionId === ctx.regionId);
  return { period, shops: perShop, regions: regionTotals, totals: sum(perShop), generatedAt: now.toISOString() };
}

interface Row {
  shopId: string;
  name: string;
  regionId: string | null;
  status: string;
  creditMinor: number;
  credits: number;
  paymentsMinor: number;
  payments: number;
  reversals: number;
  outstandingMinor: number;
  customersOwing: number;
  customers: number;
  activeCustomers30d: number;
  activeStaff: number;
  openSupportCases: number;
  quiet: boolean;
}
function emptyTotals() {
  return sum([]);
}
function sum(rows: Row[]) {
  const add = (k: keyof Row): number => rows.reduce((a, r) => a + (r[k] as number), 0);
  return {
    shops: rows.length,
    /** Shops with at least one credit or payment in the period. */
    activeShops: rows.filter((r) => r.credits + r.payments > 0).length,
    creditMinor: add("creditMinor"),
    credits: add("credits"),
    paymentsMinor: add("paymentsMinor"),
    payments: add("payments"),
    reversals: add("reversals"),
    outstandingMinor: add("outstandingMinor"),
    customersOwing: add("customersOwing"),
    activeCustomers30d: add("activeCustomers30d"),
    activeStaff: add("activeStaff"),
    openSupportCases: add("openSupportCases"),
  };
}

/** Organization dashboard (§24): the report plus plan/billing status (finance and owner only) — progressive detail. */
export async function orgDashboard(db: Db, ctx: OrgContext, now = new Date()) {
  const report = await orgReport(db, ctx, { period: "7d", now });
  const showBilling = ctx.role === "org_owner" || ctx.role === "org_finance";
  return {
    organization: { id: ctx.merchantId, name: ctx.name, status: ctx.status, role: ctx.role, regionId: ctx.regionId },
    report,
    plan: showBilling ? { limits: await limitsFor(db, ctx.merchantId), usage: await usage(db, ctx.merchantId) } : null,
  };
}

/** Billing view (§27): who pays and what the plan allows. Owner and finance only. */
export async function orgBilling(db: Db, ctx: OrgContext) {
  await requireOrgPermission(db, ctx, "org.view_billing");
  return { billingAccount: { organizationId: ctx.merchantId, payer: "organization" as const }, limits: await limitsFor(db, ctx.merchantId), usage: await usage(db, ctx.merchantId) };
}

/** Actions shown in the organization audit view: administration and operations, never sign-in or security internals (§41). */
const ORG_AUDIT_ACTIONS = /^(org\.|staff\.|shop\.|customer\.(created|updated|restricted|reactivated)|credit_limit\.changed|transaction\.reversed|credit\.over_limit_override|reminder\.queued|intelligence\.reminder_policy_updated|payment\.refund)/;

export async function orgAudit(db: Db, ctx: OrgContext, q: { before?: string; shopId?: string } = {}) {
  await requireOrgPermission(db, ctx, "org.view_audit");
  const ids = await shopIdsInScope(db, ctx, { shopId: q.shopId });
  if (q.before && Number.isNaN(Date.parse(q.before))) throw new AppError("VALIDATION", { fields: { before: "invalid" } });
  const rows = await db
    .select({ id: auditLogs.id, action: auditLogs.action, entityType: auditLogs.entityType, entityId: auditLogs.entityId, shopId: auditLogs.shopId, actor: users.name, at: auditLogs.createdAt, metadata: auditLogs.metadata })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(
      and(
        or(
          ids.length ? inArray(auditLogs.shopId, ids) : sql`false`,
          q.shopId ? sql`false` : and(isNull(auditLogs.shopId), sql`${auditLogs.metadata}->>'merchantId' = ${ctx.merchantId}`),
        ),
        q.before ? lt(auditLogs.createdAt, new Date(q.before)) : undefined,
      ),
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(200);
  return rows
    .filter((r) => ORG_AUDIT_ACTIONS.test(r.action))
    .slice(0, 100)
    .map(({ metadata, ...r }) => {
      const m = (metadata ?? {}) as Record<string, unknown>;
      // Only non-sensitive context: roles, reasons, from/to. Never phone numbers, tokens or amounts of individual customers.
      return { ...r, detail: Object.fromEntries(Object.entries(m).filter(([k]) => ["role", "orgRole", "reason", "from", "to", "kind", "scope"].includes(k))) };
    });
}
