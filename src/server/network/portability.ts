import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { customerAccounts, customerNotes, customerTags, customers, ledgerTransactions, networkConnections, inventoryMovements, payments, saleLines, sales, shopPublicProfiles, stockLocations, shops, staffMembers, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor, MerchantContext } from "../auth/context";
import { requirePermission } from "../auth/context";
import { consume } from "../resilience/rate-limit";
import { writeAudit } from "../domain/audit";
import { logAccess } from "./access";
import { myNetwork } from "./connections";

/**
 * Data portability (Phase 19 §32–§34). Both exports are: authenticated by the
 * session, scoped to what the caller already sees, rate-limited, audited, and
 * returned once over the authenticated connection (nothing is stored, so
 * there is no link to expire or leak). Organization exports already exist
 * (org reports export, Phase 13).
 */
export const EXPORT_LIMITS = { customerPerHour: 5, merchantPerHour: 3, merchantMaxLedgerRows: 100_000 } as const;

/** Everything about the signed-in person: identity, their accounts and history at each shop, consents, connections, accesses. */
export async function customerExport(db: Db, actor: Actor) {
  const r = await consume(db, `xc:${actor.userId}`, EXPORT_LIMITS.customerPerHour, 3600);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
  const [person] = await db.select().from(customers).where(eq(customers.phone, actor.phone)).limit(1);
  const accounts = person
    ? await db
        .select({ id: customerAccounts.id, shopName: shops.name, displayName: customerAccounts.displayName, balanceMinor: customerAccounts.balanceMinor, creditLimitMinor: customerAccounts.creditLimitMinor, status: customerAccounts.status, since: customerAccounts.createdAt })
        .from(customerAccounts)
        .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
        .where(eq(customerAccounts.customerId, person.id))
    : [];
  const ledger = accounts.length
    ? await db
        .select({ accountId: ledgerTransactions.accountId, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, balanceAfterMinor: ledgerTransactions.balanceAfterMinor, reference: ledgerTransactions.reference, reversesTransactionId: ledgerTransactions.reversesTransactionId, at: ledgerTransactions.createdAt })
        .from(ledgerTransactions)
        .where(inArray(ledgerTransactions.accountId, accounts.map((a) => a.id)))
        .orderBy(asc(ledgerTransactions.createdAt))
        .limit(50_000)
    : [];
  // Phase 20: what shops record about the person in their CRM and POS (data-subject access, §78).
  const ids = accounts.map((a) => a.id);
  const [notes, tags, purchases] = ids.length
    ? await Promise.all([
        db.select({ accountId: customerNotes.accountId, category: customerNotes.category, body: customerNotes.body, at: customerNotes.createdAt, deletedAt: customerNotes.deletedAt }).from(customerNotes).where(inArray(customerNotes.accountId, ids)).limit(5_000),
        db.select({ accountId: customerTags.accountId, tag: customerTags.tag }).from(customerTags).where(inArray(customerTags.accountId, ids)).limit(5_000),
        db.select({ accountId: sales.accountId, receipt: sales.receiptNumber, status: sales.status, totalMinor: sales.totalMinor, cashMinor: sales.cashMinor, creditMinor: sales.creditMinor, at: sales.createdAt }).from(sales).where(inArray(sales.accountId, ids)).orderBy(asc(sales.createdAt)).limit(50_000),
      ])
    : [[], [], []];
  const network = await myNetwork(db, actor);
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "network.export_customer", entityType: "customer", entityId: person?.id ?? null, requestId: actor.requestId, metadata: { accounts: accounts.length, rows: ledger.length } });
  await logAccess(db, { actorType: "customer", actorId: actor.userId, customerId: person?.id ?? null, resource: "customer_export", resourceCount: ledger.length, purpose: "data_portability", requestId: actor.requestId });
  return {
    exportedAt: new Date().toISOString(),
    format: "kredi-customer-export/2",
    currency: "MAD",
    identity: { phone: actor.phone, preferredLanguage: person?.preferredLocale ?? null, smsOptOut: person?.smsOptOut ?? false, since: person?.createdAt ?? null },
    accounts: accounts.map((a) => ({
      ...a,
      history: ledger.filter((l) => l.accountId === a.id).map(({ accountId: _a, ...l }) => l),
      purchases: purchases.filter((x) => x.accountId === a.id).map(({ accountId: _p, ...x }) => x),
      tags: tags.filter((x) => x.accountId === a.id).map((x) => x.tag),
      notes: notes.filter((x) => x.accountId === a.id).map(({ accountId: _n, ...x }) => x),
    })),
    network,
  };
}

/** The shop's own data (owner only): profile, staff, customers, ledger, digital payments. Never another shop's. */
export async function merchantExport(db: Db, ctx: MerchantContext) {
  await requirePermission(db, ctx, "shop.settings");
  const r = await consume(db, `xm:${ctx.shop.id}`, EXPORT_LIMITS.merchantPerHour, 3600);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(ledgerTransactions).where(eq(ledgerTransactions.shopId, ctx.shop.id));
  if ((n?.n ?? 0) > EXPORT_LIMITS.merchantMaxLedgerRows) throw new AppError("VALIDATION", { fields: { export: "too_large_use_scheduled_export" } });
  const [shop] = await db.select().from(shops).where(eq(shops.id, ctx.shop.id)).limit(1);
  const [profile] = await db.select().from(shopPublicProfiles).where(eq(shopPublicProfiles.shopId, ctx.shop.id)).limit(1);
  const staff = await db.select({ name: users.name, phone: users.phone, role: staffMembers.role, status: staffMembers.status }).from(staffMembers).innerJoin(users, eq(users.id, staffMembers.userId)).where(eq(staffMembers.shopId, ctx.shop.id));
  const accounts = await db
    .select({ id: customerAccounts.id, name: customerAccounts.displayName, phone: customers.phone, notes: customerAccounts.notes, creditLimitMinor: customerAccounts.creditLimitMinor, balanceMinor: customerAccounts.balanceMinor, status: customerAccounts.status, createdAt: customerAccounts.createdAt })
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(eq(customerAccounts.shopId, ctx.shop.id))
    .orderBy(asc(customerAccounts.createdAt));
  const ledger = await db
    .select({ id: ledgerTransactions.id, accountId: ledgerTransactions.accountId, seq: ledgerTransactions.accountSeq, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, effectMinor: ledgerTransactions.effectMinor, balanceAfterMinor: ledgerTransactions.balanceAfterMinor, reference: ledgerTransactions.reference, paymentMethod: ledgerTransactions.paymentMethod, reversesTransactionId: ledgerTransactions.reversesTransactionId, reason: ledgerTransactions.reason, source: ledgerTransactions.source, at: ledgerTransactions.createdAt })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.shopId, ctx.shop.id))
    .orderBy(asc(ledgerTransactions.accountId), asc(ledgerTransactions.accountSeq));
  const digital = await db
    .select({ id: payments.id, accountId: payments.accountId, amountMinor: payments.amountMinor, status: payments.status, provider: payments.provider, createdAt: payments.createdAt, succeededAt: payments.succeededAt })
    .from(payments)
    .where(eq(payments.shopId, ctx.shop.id));
  // Phase 20 commerce records of this shop (bounded like the ledger; larger histories use the scheduled export).
  const [shopSales, shopLines, movements] = await Promise.all([
    db.select({ id: sales.id, receipt: sales.receiptNumber, status: sales.status, accountId: sales.accountId, subtotalMinor: sales.subtotalMinor, discountMinor: sales.discountMinor, taxMinor: sales.taxMinor, totalMinor: sales.totalMinor, cashMinor: sales.cashMinor, creditMinor: sales.creditMinor, returnedMinor: sales.returnedMinor, at: sales.createdAt }).from(sales).where(eq(sales.shopId, ctx.shop.id)).orderBy(asc(sales.createdAt)).limit(EXPORT_LIMITS.merchantMaxLedgerRows),
    db.select({ saleId: saleLines.saleId, name: saleLines.name, sku: saleLines.sku, qtyMilli: saleLines.qtyMilli, unitPriceMinor: saleLines.unitPriceMinor, discountMinor: saleLines.discountMinor, lineTotalMinor: saleLines.lineTotalMinor, returnedQtyMilli: saleLines.returnedQtyMilli }).from(saleLines).innerJoin(sales, eq(sales.id, saleLines.saleId)).where(eq(sales.shopId, ctx.shop.id)).limit(EXPORT_LIMITS.merchantMaxLedgerRows),
    db.select({ productId: inventoryMovements.productId, type: inventoryMovements.type, qtyMilli: inventoryMovements.qtyMilli, sourceType: inventoryMovements.sourceType, reason: inventoryMovements.reason, at: inventoryMovements.createdAt }).from(inventoryMovements).innerJoin(stockLocations, eq(stockLocations.id, inventoryMovements.locationId)).where(eq(stockLocations.shopId, ctx.shop.id)).orderBy(asc(inventoryMovements.createdAt)).limit(EXPORT_LIMITS.merchantMaxLedgerRows),
  ]);
  const conns = await db.select({ accountId: networkConnections.accountId, status: networkConnections.status, requestedAt: networkConnections.requestedAt, revokedAt: networkConnections.revokedAt }).from(networkConnections).where(and(eq(networkConnections.shopId, ctx.shop.id)));
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "network.export_merchant", entityType: "shop", entityId: ctx.shop.id, requestId: ctx.requestId, metadata: { customers: accounts.length, ledgerRows: ledger.length } });
  return {
    exportedAt: new Date().toISOString(),
    format: "kredi-merchant-export/2",
    currency: "MAD",
    shop: { id: shop!.id, name: shop!.name, area: shop!.addressArea, timezone: shop!.timezone, createdAt: shop!.createdAt },
    publicProfile: profile ?? null,
    staff,
    customers: accounts,
    ledger,
    digitalPayments: digital,
    networkConnections: conns,
    sales: shopSales,
    saleLines: shopLines,
    inventoryMovements: movements,
  };
}
