import "server-only";
import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { formatMoney } from "@/lib/money";
import { formatWhen } from "@/lib/dates";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { receiptLinks, shops } from "../db/schema";
import { AppError } from "../errors";
import { log } from "../log";
import { randomToken, sha256 } from "../secret";
import { requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "./audit";
import { inc } from "../metrics";
import { getReceipt, getReceipt as getReceiptFromLedger } from "./ledger";

type Receipt = Awaited<ReturnType<typeof getReceipt>>;

/**
 * Plain-text receipt, built only from the ledger rows returned by getReceipt
 * (never from client-side figures). Used for download, WhatsApp, SMS and the
 * native share sheet. No phone number and no other customer's data.
 */
export function receiptText(r: Receipt, locale: Locale, tz: string): string {
  log.info("receipt.generated", { transactionId: r.transaction.id, locale });
  const t = translator(locale);
  const tx = r.transaction;
  const money = (m: number) => formatMoney(m, locale);
  const sign = tx.effectMinor >= 0 ? "+" : "−";
  const status = tx.status === "reversed" ? t("status.reversed") : r.settled ? t("success.settled") : t("status.posted");
  const lines = [
    t("receipt.heading"),
    `${t("receipt.shop")} : ${r.shopName}`,
    `${t("receipt.customer")} : ${r.customerName}`,
    `${t("receipt.operation")} : ${t(`tx.${tx.type}`)}${tx.reversesReference ? ` (${t("receipt.reverses", { reference: tx.reversesReference })})` : ""}`,
    `${t("receipt.amount")} : ${sign}${money(tx.amountMinor)}`,
    `${t("receipt.reference")} : ${tx.reference}`,
    `${t("receipt.date")} : ${formatWhen(tx.postedAt, locale, new Date(), tz)}`,
    `${t("receipt.previousBalance")} : ${money(r.previousBalanceMinor)}`,
    ...(r.replacement ? [`${t("success.replacementLine")} : +${money(r.replacement.amountMinor)} (${r.replacement.reference})`] : []),
    `${t("receipt.newBalance")} : ${money(r.newBalanceMinor)}`,
    `${t("receipt.status")} : ${status}`,
    "",
    t("receipt.footer"),
  ];
  return lines.join("\n");
}

// ---------------------------------------------------------------- receipt service (Phase 5 §40–42)

/**
 * The one way to get a receipt: from the ledger, scoped to a shop. The KREDI
 * reference on it is the ledger transaction's reference, never a new one.
 */
export async function buildReceipt(db: Executor, shopId: string, transactionId: string) {
  try {
    return await getReceiptFromLedger(db, { shop: { id: shopId } }, transactionId);
  } catch (e) {
    if (!(e instanceof AppError)) {
      inc("receipt_generation_failures");
      log.error("receipt.generation_failed", { transactionId, error: e });
    }
    throw e;
  }
}

export const RECEIPT_LINK_TTL_MS = 7 * 24 * 3_600_000;

/**
 * Shareable link (§42): random 32-byte token, only its hash stored, 7-day
 * expiry, revocable, access counted and audited. The URL is /r/<token>: no
 * id, amount, name or phone in it.
 */
export async function createReceiptLink(db: Db, ctx: MerchantContext, transactionId: string) {
  await requirePermission(db, ctx, "customer.read");
  await buildReceipt(db, ctx.shop.id, transactionId); // NOT_FOUND for another shop's transaction
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + RECEIPT_LINK_TTL_MS);
  const [row] = await db
    .insert(receiptLinks)
    .values({ tokenHash: sha256(token), transactionId, shopId: ctx.shop.id, createdBy: ctx.userId, expiresAt })
    .returning({ id: receiptLinks.id });
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "receipt.link_created", entityType: "receipt_link", entityId: row!.id, requestId: ctx.requestId, metadata: { transactionId } });
  log.info("receipt.link_created", { linkId: row!.id });
  return { id: row!.id, path: `/r/${token}`, expiresAt: expiresAt.toISOString() };
}

export async function revokeReceiptLink(db: Db, ctx: MerchantContext, linkId: string) {
  await requirePermission(db, ctx, "customer.read");
  const [row] = await db
    .update(receiptLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(receiptLinks.id, linkId), eq(receiptLinks.shopId, ctx.shop.id), isNull(receiptLinks.revokedAt)))
    .returning({ id: receiptLinks.id });
  if (!row) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "receipt.link_revoked", entityType: "receipt_link", entityId: linkId, requestId: ctx.requestId });
  return { revoked: true };
}

/** Public read of a shared receipt. Null when unknown, expired or revoked (same answer: no oracle). */
export async function openReceiptLink(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  const [link] = await db.select().from(receiptLinks).where(eq(receiptLinks.tokenHash, sha256(token))).limit(1);
  if (!link || link.revokedAt || link.expiresAt.getTime() < Date.now()) return null;
  await db
    .update(receiptLinks)
    .set({ accessCount: sql`${receiptLinks.accessCount} + 1`, lastAccessedAt: new Date() })
    .where(eq(receiptLinks.id, link.id));
  await writeAudit(db, { shopId: link.shopId, actorUserId: null, action: "receipt.link_accessed", entityType: "receipt_link", entityId: link.id });
  const [shop] = await db.select({ timezone: shops.timezone }).from(shops).where(eq(shops.id, link.shopId)).limit(1);
  return { receipt: await buildReceipt(db, link.shopId, link.transactionId), expiresAt: link.expiresAt.toISOString(), timezone: shop?.timezone ?? "Africa/Casablanca" };
}
