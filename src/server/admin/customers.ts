import "server-only";
import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import { normalizeMoroccanMobile } from "@/lib/phone";
import { foldName } from "@/lib/search";
import type { Db } from "../db/client";
import { customerAccounts, customers, disputes, merchants, notifications, payments, shops } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { listAccountLedger } from "../domain/ledger";
import { adminAudit, authorizeAdmin, requireAdminPermission } from "./core";
import { ADMIN_PAGE, accountRef, decodeCursor, encodeCursor, maskPhone, merchantRef, REF_PATTERN } from "./util";

/**
 * Customer support view (Phase 7 §18–19). Least exposure: phone numbers are
 * masked unless the role has customer.view_pii; the merchant's private note
 * is never shown (only whether one exists); no authentication data at all.
 * Opening a customer is an audited read.
 */
export async function searchCustomers(db: Db, actor: Actor, s: { q?: string; cursor?: string | null; limit?: number }) {
  requireAdminPermission(actor, "customer.view");
  const q = s.q?.trim().slice(0, 80) ?? "";
  // No browsing: a support lookup needs a name, a phone or a reference.
  if (q.length < 2) return { items: [], next: null };
  const conds: SQL[] = [];
  const ref = REF_PATTERN.exec(q);
  const phone = normalizeMoroccanMobile(q);
  if (ref && ref[1]!.toUpperCase() === "A") conds.push(sql`${customerAccounts.id}::text like ${`${ref[2]!.toLowerCase()}%`}`);
  else if (phone) conds.push(eq(customers.phone, phone));
  else conds.push(sql`${customerAccounts.nameSearch} like ${`%${foldName(q).replace(/[%_\\]/g, "")}%`}`);
  const cur = decodeCursor(s.cursor);
  if (cur) conds.push(or(lt(customerAccounts.createdAt, new Date(cur.at)), and(eq(customerAccounts.createdAt, new Date(cur.at)), lt(customerAccounts.id, cur.id)))!);
  const limit = Math.min(s.limit ?? ADMIN_PAGE, 100);
  const rows = await db
    .select({
      id: customerAccounts.id,
      name: customerAccounts.displayName,
      phone: customers.phone,
      balanceMinor: customerAccounts.balanceMinor,
      creditLimitMinor: customerAccounts.creditLimitMinor,
      status: customerAccounts.status,
      createdAt: customerAccounts.createdAt,
      shopId: shops.id,
      shopName: shops.name,
      merchantId: shops.merchantId,
    })
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
    .where(and(...conds))
    .orderBy(desc(customerAccounts.createdAt), desc(customerAccounts.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({ ...r, reference: accountRef(r.id), merchantReference: merchantRef(r.merchantId), phone: maskPhone(r.phone, actor.adminRole) })),
    next: rows.length > limit ? encodeCursor(page[page.length - 1]!.createdAt, page[page.length - 1]!.id) : null,
  };
}

export async function customerDetail(db: Db, actor: Actor, accountId: string) {
  const [a] = await db
    .select({ account: customerAccounts, person: customers, shopName: shops.name, merchantId: shops.merchantId, merchantName: merchants.businessName, timezone: shops.timezone })
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(eq(customerAccounts.id, accountId));
  const admin = await authorizeAdmin(db, actor, "customer.view", { entityType: "customer_account", entityId: accountId, shopId: a?.account.shopId });
  if (!a) throw new AppError("NOT_FOUND");
  const ledger = await listAccountLedger(db, { shopId: a.account.shopId, accountId }, { limit: 50 });
  const pays = await db
    .select({ id: payments.id, provider: payments.provider, status: payments.status, amountMinor: payments.amountMinor, ledgerStatus: payments.ledgerStatus, createdAt: payments.createdAt })
    .from(payments)
    .where(eq(payments.accountId, accountId))
    .orderBy(desc(payments.createdAt))
    .limit(20);
  const notes = await db
    .select({ id: notifications.id, template: notifications.template, channel: notifications.channel, status: notifications.status, attempts: notifications.attempts, createdAt: notifications.createdAt })
    .from(notifications)
    .where(eq(notifications.accountId, accountId))
    .orderBy(desc(notifications.createdAt))
    .limit(20);
  const disp = await db.select({ id: disputes.id, reason: disputes.reason, status: disputes.status, createdAt: disputes.createdAt }).from(disputes).where(eq(disputes.accountId, accountId)).orderBy(desc(disputes.createdAt));
  await adminAudit(db, admin, { action: "admin.viewed", permission: "customer.view", entityType: "customer_account", entityId: accountId, shopId: a.account.shopId });
  const acc = a.account;
  return {
    account: {
      id: acc.id,
      reference: accountRef(acc.id),
      name: acc.displayName,
      balanceMinor: acc.balanceMinor,
      creditLimitMinor: acc.creditLimitMinor,
      status: acc.status,
      hasNote: Boolean(acc.notes),
      lastPaymentAt: acc.lastPaymentAt,
      lastActivityAt: acc.lastActivityAt,
      createdAt: acc.createdAt,
    },
    person: {
      phone: maskPhone(a.person.phone, admin.adminRole),
      smsOptOut: a.person.smsOptOut,
      preferredLocale: a.person.preferredLocale,
      preferredChannel: a.person.preferredChannel,
    },
    shop: { id: acc.shopId, name: a.shopName, timezone: a.timezone },
    merchant: { id: a.merchantId, reference: merchantRef(a.merchantId), name: a.merchantName },
    ledger: ledger.items,
    payments: pays,
    notifications: notes,
    disputes: disp,
  };
}
