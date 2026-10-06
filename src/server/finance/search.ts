import "server-only";
import { and, desc, eq, gte, lt, lte, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client";
import { customerAccounts, payments, shops } from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { AppError } from "../errors";

/**
 * Finance search (Phase 17 §65): payments by internal id, provider
 * reference, ledger reference, merchant, shop, organization, date range,
 * amount, status, reconciliation state. Platform admins with finance.view
 * only; results carry ids and amounts, never phone numbers.
 */
export interface FinanceSearch {
  q?: string;
  merchantId?: string;
  shopId?: string;
  status?: string;
  ledgerStatus?: string;
  minMinor?: number;
  maxMinor?: number;
  from?: Date;
  to?: Date;
  reconciliation?: "matched" | "exception" | "unreconciled";
  limit?: number;
}

export async function searchPayments(db: Db, actor: Actor, s: FinanceSearch) {
  requireAdminPermission(actor, "finance.view");
  const conds: SQL[] = [];
  const q = s.q?.trim();
  if (q) {
    if (q.length > 80) throw new AppError("VALIDATION", { fields: { q: "too_long" } });
    conds.push(
      /^[0-9a-f-]{36}$/i.test(q)
        ? sql`(${payments.id} = ${q}::uuid or ${payments.ledgerTransactionId} = ${q}::uuid)`
        : sql`(${payments.providerReference} = ${q} or exists (select 1 from payment_attempts a where a.payment_id = ${payments.id} and a.provider_reference = ${q})
              or exists (select 1 from ledger_transactions t where t.id = ${payments.ledgerTransactionId} and t.reference = ${q.toUpperCase()}))`,
    );
  }
  if (s.merchantId) conds.push(eq(shops.merchantId, s.merchantId));
  if (s.shopId) conds.push(eq(payments.shopId, s.shopId));
  if (s.status) conds.push(eq(payments.status, s.status as never));
  if (s.ledgerStatus) conds.push(eq(payments.ledgerStatus, s.ledgerStatus));
  if (s.minMinor !== undefined) conds.push(gte(payments.amountMinor, s.minMinor));
  if (s.maxMinor !== undefined) conds.push(lte(payments.amountMinor, s.maxMinor));
  if (s.from) conds.push(gte(payments.createdAt, s.from));
  if (s.to) conds.push(lt(payments.createdAt, s.to));
  if (s.reconciliation === "exception") conds.push(sql`exists (select 1 from reconciliation_exceptions x where x.payment_id = ${payments.id} and x.status in ('open','investigating','escalated'))`);
  if (s.reconciliation === "matched") conds.push(sql`exists (select 1 from reconciliation_matches m where m.payment_id = ${payments.id} and m.result = 'matched')`);
  if (s.reconciliation === "unreconciled") conds.push(sql`not exists (select 1 from reconciliation_matches m where m.payment_id = ${payments.id})`);
  return db
    .select({
      id: payments.id,
      shopId: payments.shopId,
      shopName: shops.name,
      merchantId: shops.merchantId,
      accountId: payments.accountId,
      accountName: customerAccounts.displayName,
      amountMinor: payments.amountMinor,
      currency: payments.currency,
      status: payments.status,
      ledgerStatus: payments.ledgerStatus,
      provider: payments.provider,
      providerReference: payments.providerReference,
      createdAt: payments.createdAt,
      succeededAt: payments.succeededAt,
      reconciliation: sql<string>`case
        when exists (select 1 from reconciliation_exceptions x where x.payment_id = ${payments.id} and x.status in ('open','investigating','escalated')) then 'exception'
        when exists (select 1 from reconciliation_matches m where m.payment_id = ${payments.id} and m.result = 'matched') then 'matched'
        else 'unreconciled' end`,
    })
    .from(payments)
    .innerJoin(shops, eq(shops.id, payments.shopId))
    .innerJoin(customerAccounts, eq(customerAccounts.id, payments.accountId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(payments.createdAt))
    .limit(Math.min(s.limit ?? 50, 200));
}
