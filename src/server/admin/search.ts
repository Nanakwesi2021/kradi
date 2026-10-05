import "server-only";
import { desc, eq, ilike, or } from "drizzle-orm";
import type { Db } from "../db/client";
import { ledgerTransactions, payments, supportCases, syncOperations } from "../db/schema";
import type { Actor } from "../auth/context";
import { assertAdminSession } from "./core";
import { adminCan } from "./rbac";
import { searchCustomers } from "./customers";
import { searchMerchants } from "./merchants";

/**
 * Unified admin search (Phase 7 §46–47). Each section is searched only if
 * the role may see that kind of record; a section the role cannot see is
 * absent, not "0 results" — search never reveals what exists elsewhere.
 */
export async function globalSearch(db: Db, actor: Actor, raw: string) {
  assertAdminSession(actor);
  const q = raw.trim().slice(0, 80);
  if (q.length < 2) return { q, sections: {} };
  const role = actor.adminRole;
  const sections: Record<string, unknown[]> = {};
  if (adminCan(role, "merchant.view")) sections.merchants = (await searchMerchants(db, actor, { q, limit: 5 })).items;
  if (adminCan(role, "customer.view")) sections.customers = (await searchCustomers(db, actor, { q, limit: 5 })).items;
  if (adminCan(role, "transaction.view")) {
    sections.transactions = await db
      .select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, createdAt: ledgerTransactions.createdAt })
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.reference, q.toUpperCase()))
      .limit(5);
  }
  if (adminCan(role, "payment.view")) {
    const isId = /^[0-9a-f-]{36}$/.test(q);
    sections.payments = await db
      .select({ id: payments.id, providerReference: payments.providerReference, status: payments.status, amountMinor: payments.amountMinor })
      .from(payments)
      .where(isId ? or(eq(payments.id, q), eq(payments.providerReference, q)) : eq(payments.providerReference, q))
      .limit(5);
  }
  if (adminCan(role, "support.view")) {
    sections.cases = await db
      .select({ id: supportCases.id, reference: supportCases.reference, subject: supportCases.subject, status: supportCases.status })
      .from(supportCases)
      .where(or(eq(supportCases.reference, q.toUpperCase()), ilike(supportCases.subject, `%${q.replace(/[%_\\]/g, "")}%`)))
      .orderBy(desc(supportCases.updatedAt))
      .limit(5);
  }
  if (adminCan(role, "sync.view") && /^[0-9a-f-]{36}$/.test(q)) {
    sections.syncOperations = await db.select({ id: syncOperations.id, operationId: syncOperations.operationId, kind: syncOperations.kind, status: syncOperations.status }).from(syncOperations).where(eq(syncOperations.operationId, q)).limit(5);
  }
  return { q, sections };
}
