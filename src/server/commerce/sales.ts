import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, Executor, Tx } from "../db/client";
import { cashSales, commerceTasks, customerAccounts, ledgerTransactions, merchants, products, promotions, saleLines, saleReturnLines, saleReturns, saleStatusEvents, saleTenders, sales, shops, type SaleStatus, type ReturnReason } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { newReference } from "../secret";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { can } from "../auth/permissions";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { postCredit, recordCashSale, reverseTransaction } from "../domain/ledger";
import { applyBps } from "../finance/money";
import { commerceSetting, commerceState, requireFeature } from "./config";
import { resolvePrices } from "./catalog";
import { applyMovement, shopLocation } from "./inventory";
import { recordCashMovement } from "./cash";
import { allocate, assertQty, includedTax, lineGross, mulDiv } from "./money";

/**
 * Sales (Phase 20 §17–§21, §25, §43–§46). A sale records WHAT was sold. HOW it
 * was settled is recorded by the financial services, never here:
 *
 *   cash part   → recordCashSale   (cash_sales, the existing "ventes du jour")
 *   credit part → postCredit       (the credit ledger: limit, lock, chain, audit, event)
 *   stock       → applyMovement    (inventory_movements, SALE)
 *
 * All of it happens in ONE database transaction (the financial services run
 * in a savepoint inside it): a refused credit (limit, inactive account,
 * restricted merchant…) rolls the whole sale back, so there is never a sale
 * without its money, nor money without its sale. Commerce code never writes
 * ledger_transactions, customer_accounts.balance_minor or cash_sales itself
 * (enforced by a static test).
 *
 * Lifecycle: draft → confirmed → completed → partially_returned → returned;
 * draft | confirmed → cancelled. A completed sale is never cancelled: it is
 * returned (which goes back through the financial services).
 *
 * Invariants (database CHECKs): total = subtotal − discount; once completed,
 * cash + credit = total; per line, total = gross − discount. Prices are tax
 * inclusive; tax_minor is the tax contained in the total.
 */

export const SALE_TRANSITIONS: Record<SaleStatus, readonly SaleStatus[]> = {
  draft: ["confirmed", "cancelled"],
  confirmed: ["completed", "cancelled"],
  completed: ["partially_returned", "returned"],
  partially_returned: ["partially_returned", "returned"],
  returned: [],
  cancelled: [],
};
export function assertSaleTransition(from: SaleStatus | null, to: SaleStatus) {
  if (from === null ? to !== "draft" && to !== "confirmed" : !SALE_TRANSITIONS[from].includes(to)) throw new AppError("INVALID_STATE", { from, to });
}

export interface CartLineInput {
  productId?: string;
  /** Open item (no product): name and price are required. */
  name?: string;
  qtyMilli: number;
  /** Catalog products: a manual price (sale.discount). Offline: the price the device showed. */
  unitPriceMinor?: number;
  discountMinor?: number;
}
export interface CartInput {
  operationId: string;
  accountId?: string;
  lines: CartLineInput[];
  promotionId?: string;
  cartDiscountMinor?: number;
  clientRecordedAt?: string;
  deviceId?: string;
}
export interface TenderInput {
  cashMinor: number;
  creditMinor: number;
  cashSessionId?: string;
  notify?: boolean;
  overrideLimit?: boolean;
  overrideReason?: string;
}
export type CheckoutInput = CartInput & { tender: TenderInput };
type Source = "merchant_app" | "offline_sync";

interface PricedLine {
  lineNo: number;
  productId: string | null;
  name: string;
  sku: string | null;
  unit: string;
  trackStock: boolean;
  qtyMilli: number;
  unitPriceMinor: number;
  priceId: string | null;
  priceSource: "catalog" | "manual" | "open_item" | "device_offline";
  discountMinor: number;
  discountSource: "manual" | "promotion" | null;
  taxRateBp: number;
  taxMinor: number;
  grossMinor: number;
  lineTotalMinor: number;
}
interface PricedCart {
  lines: PricedLine[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  promotionId: string | null;
  manualDiscountMinor: number;
  offlinePriceDifferences: { productId: string; deviceMinor: number; catalogMinor: number | null }[];
}

export function payloadHash(input: CartInput & { tender?: Omit<TenderInput, "notify"> & { notify?: boolean } }): string {
  const canonical = {
    accountId: input.accountId ?? null,
    lines: input.lines.map((l) => ({ p: l.productId ?? null, n: l.productId ? null : (l.name ?? null), q: l.qtyMilli, u: l.unitPriceMinor ?? null, d: l.discountMinor ?? 0 })),
    promotionId: input.promotionId ?? null,
    cartDiscountMinor: input.cartDiscountMinor ?? 0,
    tender: input.tender ? { cash: input.tender.cashMinor, credit: input.tender.creditMinor, session: input.tender.cashSessionId ?? null } : null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Server-side pricing of a cart. The client sends products and quantities; amounts come from here. */
async function priceCart(db: Executor, ctx: MerchantContext, input: CartInput, at: Date, source: Source): Promise<PricedCart> {
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 100) throw new AppError("VALIDATION", { fields: { lines: "1_100" } });
  const ids = [...new Set(input.lines.flatMap((l) => (l.productId ? [l.productId] : [])))];
  const rows = ids.length ? await db.select().from(products).where(and(inArray(products.id, ids), eq(products.merchantId, ctx.shop.merchantId), eq(products.status, "active"))) : [];
  // Unknown, archived and other-organization products are all NOT_FOUND.
  if (rows.length !== ids.length) throw new AppError("NOT_FOUND", { reason: "product" });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const prices = await resolvePrices(db, ctx.shop.id, ids, at);
  const manualAllowed = can(ctx.role, "sale.discount");
  const offlinePriceDifferences: PricedCart["offlinePriceDifferences"] = [];

  const lines: PricedLine[] = input.lines.map((l, i) => {
    if (l.productId) {
      const p = byId.get(l.productId)!;
      assertQty(p.unit, l.qtyMilli, `lines.${i}.qtyMilli`);
      const price = prices.get(p.id) ?? null;
      let unit: number;
      let priceSource: PricedLine["priceSource"] = "catalog";
      if (l.unitPriceMinor !== undefined && l.unitPriceMinor !== price?.priceMinor) {
        if (!Number.isSafeInteger(l.unitPriceMinor) || l.unitPriceMinor < 0) throw new AppError("VALIDATION", { fields: { [`lines.${i}.unitPriceMinor`]: "non_negative_integer" } });
        if (source === "offline_sync") {
          // The sale happened at the price the device showed. Accepted (never lose a sale), flagged for review.
          priceSource = "device_offline";
          offlinePriceDifferences.push({ productId: p.id, deviceMinor: l.unitPriceMinor, catalogMinor: price?.priceMinor ?? null });
        } else {
          if (!manualAllowed) throw new AppError("FORBIDDEN", { permission: "sale.discount", reason: "manual_price" });
          priceSource = "manual";
        }
        unit = l.unitPriceMinor;
      } else {
        if (!price) throw new AppError("VALIDATION", { fields: { [`lines.${i}.productId`]: "no_price" } });
        unit = price.priceMinor;
      }
      const gross = lineGross(unit, l.qtyMilli);
      return { lineNo: i + 1, productId: p.id, name: p.name, sku: p.sku, unit: p.unit, trackStock: p.trackStock, qtyMilli: l.qtyMilli, unitPriceMinor: unit, priceId: priceSource === "catalog" ? price!.priceId : null, priceSource, discountMinor: 0, discountSource: null, taxRateBp: p.taxRateBp, taxMinor: 0, grossMinor: gross, lineTotalMinor: gross };
    }
    const name = (l.name ?? "").trim();
    if (name.length < 1 || name.length > 80 || /[<>{}\u0000-\u001f]/.test(name)) throw new AppError("VALIDATION", { fields: { [`lines.${i}.name`]: "required" } });
    if (l.unitPriceMinor === undefined || !Number.isSafeInteger(l.unitPriceMinor) || l.unitPriceMinor <= 0) throw new AppError("VALIDATION", { fields: { [`lines.${i}.unitPriceMinor`]: "required" } });
    assertQty("piece", l.qtyMilli, `lines.${i}.qtyMilli`);
    const gross = lineGross(l.unitPriceMinor, l.qtyMilli);
    return { lineNo: i + 1, productId: null, name, sku: null, unit: "piece", trackStock: false, qtyMilli: l.qtyMilli, unitPriceMinor: l.unitPriceMinor, priceId: null, priceSource: "open_item", discountMinor: 0, discountSource: null, taxRateBp: 0, taxMinor: 0, grossMinor: gross, lineTotalMinor: gross };
  });
  const subtotal = lines.reduce((s, l) => s + l.grossMinor, 0);

  // Discounts: a promotion OR manual discounts, never both on one sale.
  const manualLine = input.lines.reduce((s, l) => s + (l.discountMinor ?? 0), 0);
  const manualCart = input.cartDiscountMinor ?? 0;
  if (input.promotionId && (manualLine || manualCart)) throw new AppError("VALIDATION", { fields: { promotionId: "not_with_manual_discount" } });
  let promotionId: string | null = null;
  if (manualLine || manualCart) {
    if (!manualAllowed) throw new AppError("FORBIDDEN", { permission: "sale.discount" });
    const cap = (await commerceSetting(db, ctx.shop.merchantId, ctx.shop.id, "max_manual_discount_bp")).value;
    if (!Number.isSafeInteger(manualCart) || manualCart < 0) throw new AppError("VALIDATION", { fields: { cartDiscountMinor: "non_negative_integer" } });
    if (manualLine + manualCart > applyBps(subtotal, cap)) throw new AppError("VALIDATION", { fields: { discount: "above_limit" }, maxBp: cap });
    input.lines.forEach((l, i) => {
      const d = l.discountMinor ?? 0;
      if (!Number.isSafeInteger(d) || d < 0 || d > lines[i]!.grossMinor) throw new AppError("VALIDATION", { fields: { [`lines.${i}.discountMinor`]: "range" } });
      lines[i]!.discountMinor = d;
    });
    const parts = allocate(manualCart, lines.map((l) => l.grossMinor - l.discountMinor));
    lines.forEach((l, i) => (l.discountMinor += parts[i]!));
    lines.forEach((l) => (l.discountSource = l.discountMinor > 0 ? "manual" : null));
  } else if (input.promotionId) {
    const [p] = await db.select().from(promotions).where(and(eq(promotions.id, input.promotionId), eq(promotions.merchantId, ctx.shop.merchantId))).limit(1);
    const usable = p && p.status === "active" && (p.shopId === null || p.shopId === ctx.shop.id) && p.startsAt <= at && p.endsAt > at && (p.usageLimit === null || p.uses < p.usageLimit) && subtotal >= p.minSubtotalMinor;
    if (!usable) throw new AppError("VALIDATION", { fields: { promotionId: "unavailable" } });
    promotionId = p.id;
    if (p.kind === "percent_product") {
      const set = new Set(p.productIds);
      for (const l of lines) if (l.productId && set.has(l.productId)) l.discountMinor = applyBps(l.grossMinor, p.percentBp!);
    } else {
      const amount = p.kind === "percent_cart" ? applyBps(subtotal, p.percentBp!) : Math.min(p.amountMinor!, subtotal);
      const parts = allocate(amount, lines.map((l) => l.grossMinor));
      lines.forEach((l, i) => (l.discountMinor = parts[i]!));
    }
    lines.forEach((l) => (l.discountSource = l.discountMinor > 0 ? "promotion" : null));
  }
  for (const l of lines) {
    l.lineTotalMinor = l.grossMinor - l.discountMinor;
    l.taxMinor = includedTax(l.lineTotalMinor, l.taxRateBp);
  }
  const discount = lines.reduce((s, l) => s + l.discountMinor, 0);
  return {
    lines,
    subtotalMinor: subtotal,
    discountMinor: discount,
    taxMinor: lines.reduce((s, l) => s + l.taxMinor, 0),
    totalMinor: subtotal - discount,
    promotionId,
    manualDiscountMinor: promotionId ? 0 : discount,
    offlinePriceDifferences,
  };
}

async function sameShopAccount(db: Executor, ctx: MerchantContext, accountId: string) {
  const [a] = await db.select({ id: customerAccounts.id, status: customerAccounts.status, name: customerAccounts.displayName }).from(customerAccounts).where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, ctx.shop.id))).limit(1);
  if (!a) throw new AppError("NOT_FOUND");
  return a;
}

async function insertSale(tx: Tx, ctx: MerchantContext, input: CartInput, cart: PricedCart, opts: { status: "draft" | "confirmed"; hash: string; source: Source; locationId: string | null; cashSessionId?: string | null; orderId?: string | null; channel?: "pos" | "order" }) {
  const clientTime = input.clientRecordedAt ? new Date(input.clientRecordedAt) : null;
  const [sale] = await tx
    .insert(sales)
    .values({
      merchantId: ctx.shop.merchantId,
      shopId: ctx.shop.id,
      accountId: input.accountId ?? null,
      status: opts.status,
      receiptNumber: newReference("S"),
      subtotalMinor: cart.subtotalMinor,
      discountMinor: cart.discountMinor,
      taxMinor: cart.taxMinor,
      totalMinor: cart.totalMinor,
      channel: opts.channel ?? "pos",
      source: opts.source,
      clientOperationId: input.operationId,
      payloadHash: opts.hash,
      promotionId: cart.promotionId,
      cashSessionId: opts.cashSessionId ?? null,
      orderId: opts.orderId ?? null,
      locationId: opts.locationId,
      createdBy: ctx.userId,
      deviceId: input.deviceId ?? null,
      clientRecordedAt: clientTime && !Number.isNaN(clientTime.getTime()) ? clientTime : null,
    })
    .returning();
  await tx.insert(saleLines).values(cart.lines.map((l) => ({ saleId: sale!.id, lineNo: l.lineNo, productId: l.productId, name: l.name, sku: l.sku, unit: l.unit, qtyMilli: l.qtyMilli, unitPriceMinor: l.unitPriceMinor, priceId: l.priceId, priceSource: l.priceSource, discountMinor: l.discountMinor, discountSource: l.discountSource, taxRateBp: l.taxRateBp, taxMinor: l.taxMinor, grossMinor: l.grossMinor, lineTotalMinor: l.lineTotalMinor })));
  await tx.insert(saleStatusEvents).values({ saleId: sale!.id, fromStatus: null, toStatus: opts.status, actorUserId: ctx.userId });
  return sale!;
}

async function transition(tx: Tx, ctx: MerchantContext, saleId: string, from: SaleStatus, to: SaleStatus, set: Partial<typeof sales.$inferInsert> = {}, reason?: string) {
  assertSaleTransition(from, to);
  const [s] = await tx.update(sales).set({ ...set, status: to, updatedAt: new Date() }).where(and(eq(sales.id, saleId), eq(sales.status, from))).returning();
  if (!s) throw new AppError("INVALID_STATE", { from, to });
  await tx.insert(saleStatusEvents).values({ saleId, fromStatus: from, toStatus: to, actorUserId: ctx.userId, reason: reason ?? null });
  return s;
}

/**
 * Settles a confirmed sale through the financial services and moves the
 * stock, then completes it. Runs inside the sale's transaction.
 */
async function settle(tx: Tx, ctx: MerchantContext, sale: typeof sales.$inferSelect, lines: { productId: string | null; trackStock: boolean; qtyMilli: number }[], tender: TenderInput, source: Source, inventoryOn: boolean) {
  const cash = tender.cashMinor;
  const credit = tender.creditMinor;
  if (!Number.isSafeInteger(cash) || !Number.isSafeInteger(credit) || cash < 0 || credit < 0) throw new AppError("VALIDATION", { fields: { tender: "non_negative_integers" } });
  if (cash + credit !== sale.totalMinor) throw new AppError("VALIDATION", { fields: { tender: "must_equal_total" }, totalMinor: sale.totalMinor });
  if (credit > 0 && !sale.accountId) throw new AppError("VALIDATION", { fields: { accountId: "required_for_credit" } });
  const op = sale.clientOperationId;
  const note = `${sale.receiptNumber}`;
  let creditTxId: string | null = null;
  let balanceAfterMinor: number | null = null;

  if (credit > 0) {
    // The ledger service decides: permission, active shop, account status, limit, override, idempotency.
    const r = await postCredit(tx as unknown as Db, ctx, sale.accountId!, { amountMinor: credit, note, operationId: `${op}:credit`, notify: tender.notify ?? true, overrideLimit: source === "offline_sync" ? false : Boolean(tender.overrideLimit), overrideReason: source === "offline_sync" ? undefined : tender.overrideReason, clientRecordedAt: sale.clientRecordedAt?.toISOString(), deviceId: sale.deviceId ?? undefined }, source);
    creditTxId = r.transaction.id;
    balanceAfterMinor = r.transaction.balanceAfterMinor;
    await tx.insert(saleTenders).values({ saleId: sale.id, method: "credit", amountMinor: credit, ledgerTransactionId: creditTxId });
  }
  if (cash > 0) {
    const c = await recordCashSale(tx as unknown as Db, ctx, { amountMinor: cash, note, operationId: `${op}:cash`, clientRecordedAt: sale.clientRecordedAt?.toISOString(), deviceId: sale.deviceId ?? undefined });
    await tx.insert(saleTenders).values({ saleId: sale.id, method: "cash", amountMinor: cash, cashSaleId: c.id });
    if (tender.cashSessionId) await recordCashMovement(tx, ctx, { sessionId: tender.cashSessionId, type: "sale", amountMinor: cash, operationId: `sale:${sale.id}`, saleId: sale.id });
  }

  if (inventoryOn && sale.locationId) {
    const qty = new Map<string, number>();
    for (const l of lines) if (l.productId && l.trackStock) qty.set(l.productId, (qty.get(l.productId) ?? 0) + l.qtyMilli);
    for (const [productId, q] of qty) {
      await applyMovement(tx, { merchantId: ctx.shop.merchantId, locationId: sale.locationId, productId, type: "SALE", qtyMilli: -q, sourceType: "sale", sourceId: sale.id, operationId: `sale:${sale.id}:${productId}`, actorUserId: ctx.userId, deviceId: sale.deviceId, occurredAt: sale.clientRecordedAt ?? new Date(), guardNegative: false });
    }
  }
  if (sale.promotionId) {
    const used = await tx.update(promotions).set({ uses: sql`${promotions.uses} + 1` }).where(and(eq(promotions.id, sale.promotionId), sql`(${promotions.usageLimit} is null or ${promotions.uses} < ${promotions.usageLimit})`)).returning({ id: promotions.id });
    if (!used.length) throw new AppError("VALIDATION", { fields: { promotionId: "unavailable" } });
  }
  const done = await transition(tx, ctx, sale.id, "confirmed", "completed", { cashMinor: cash, creditMinor: credit, creditTransactionId: creditTxId, completedAt: new Date(), cashSessionId: tender.cashSessionId ?? sale.cashSessionId });
  await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.sale_completed", entityType: "sale", entityId: sale.id, requestId: ctx.requestId, metadata: { receipt: sale.receiptNumber, totalMinor: sale.totalMinor, cashMinor: cash, creditMinor: credit, accountId: sale.accountId, source, operationId: op, creditTransactionId: creditTxId } });
  await emit(tx, { shopId: ctx.shop.id, type: "SaleCompleted", aggregateType: "sale", aggregateId: sale.id, payload: { saleId: sale.id, receipt: sale.receiptNumber, totalMinor: sale.totalMinor, cashMinor: cash, creditMinor: credit, accountId: sale.accountId, lines: lines.length, source } });
  return { sale: done, balanceAfterMinor };
}

async function auditRejection(db: Db, ctx: MerchantContext, operationId: string, e: unknown) {
  if (!(e instanceof AppError)) return;
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.sale_rejected", entityType: "sale", entityId: null, requestId: ctx.requestId, metadata: { operationId, code: e.code } });
}

async function findByOperation(db: Executor, shopId: string, operationId: string) {
  const [s] = await db.select().from(sales).where(and(eq(sales.shopId, shopId), eq(sales.clientOperationId, operationId))).limit(1);
  return s ?? null;
}

/**
 * POS checkout. Idempotent by operation id (a retried or offline-replayed
 * checkout returns the first result; the same id with another cart is
 * IDEMPOTENCY_MISMATCH).
 */
export async function checkout(db: Db, ctx: MerchantContext, input: CheckoutInput, source: Source = "merchant_app", opts: { channel?: "pos" | "order"; orderId?: string; pricedAt?: Date; inTx?: (tx: Tx, saleId: string) => Promise<void> } = {}) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  const hash = payloadHash(input);
  const replay = async () => {
    const prev = await findByOperation(db, ctx.shop.id, input.operationId);
    if (!prev) return null;
    if (prev.payloadHash !== hash) throw new AppError("IDEMPOTENCY_MISMATCH");
    return { ...(await saleDetail(db, ctx.shop.id, prev.id)), replayed: true };
  };
  const first = await replay();
  if (first) return first;
  if (input.accountId) await sameShopAccount(db, ctx, input.accountId);
  if (input.tender.cashSessionId) await requireFeature(db, ctx, "cash");
  const at = opts.pricedAt ?? (source === "offline_sync" && input.clientRecordedAt ? new Date(input.clientRecordedAt) : new Date());
  const states = await commerceState(db, ctx.shop.merchantId, ctx.shop.id);
  const inventoryOn = states.some((s) => s.feature === "inventory" && s.usable);
  try {
    const result = await db.transaction(async (tx) => {
      const cart = await priceCart(tx, ctx, input, Number.isNaN(at.getTime()) ? new Date() : at, source);
      const loc = inventoryOn ? await shopLocation(tx, ctx) : null;
      const sale = await insertSale(tx, ctx, input, cart, { status: "confirmed", hash, source, locationId: loc?.id ?? null, cashSessionId: input.tender.cashSessionId ?? null, channel: opts.channel, orderId: opts.orderId });
      const r = await settle(tx, ctx, sale, cart.lines, input.tender, source, inventoryOn);
      if (opts.inTx) await opts.inTx(tx, sale.id);
      if (cart.manualDiscountMinor > 0) await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.discount_applied", entityType: "sale", entityId: sale.id, requestId: ctx.requestId, metadata: { discountMinor: cart.manualDiscountMinor, subtotalMinor: cart.subtotalMinor, manualPrices: cart.lines.filter((l) => l.priceSource === "manual").length } });
      if (cart.offlinePriceDifferences.length) {
        await tx.insert(commerceTasks).values({ shopId: ctx.shop.id, kind: "alert", title: "offline_price_difference", body: { saleId: sale.id, receipt: sale.receiptNumber, differences: cart.offlinePriceDifferences }, source: "system", relatedType: "sale", relatedId: sale.id, dedupeKey: `offline_price:${sale.id}` }).onConflictDoNothing();
      }
      return r;
    });
    return { ...(await saleDetail(db, ctx.shop.id, result.sale.id)), balanceAfterMinor: result.balanceAfterMinor, replayed: false };
  } catch (e) {
    if (isUniqueViolation(e, "sales_shop_op_uq")) {
      const again = await replay();
      if (again) return again;
    }
    await auditRejection(db, ctx, input.operationId, e);
    throw e;
  }
}

/**
 * Price a cart without writing anything (the POS shows these server totals
 * before the cashier chooses cash / credit). Same rules as checkout.
 */
export async function quoteCart(db: Db, ctx: MerchantContext, input: Omit<CartInput, "operationId">) {
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  const cart = await priceCart(db, ctx, { ...input, operationId: "quote" }, new Date(), "merchant_app");
  return {
    lines: cart.lines.map((l) => ({ lineNo: l.lineNo, productId: l.productId, name: l.name, unit: l.unit, qtyMilli: l.qtyMilli, unitPriceMinor: l.unitPriceMinor, priceSource: l.priceSource, discountMinor: l.discountMinor, discountSource: l.discountSource, taxMinor: l.taxMinor, lineTotalMinor: l.lineTotalMinor })),
    subtotalMinor: cart.subtotalMinor,
    discountMinor: cart.discountMinor,
    taxMinor: cart.taxMinor,
    totalMinor: cart.totalMinor,
    currency: "MAD" as const,
  };
}

/** Park a cart (draft): priced now, no money, no stock. Completed later with `completeDraft`, or cancelled. */
export async function parkSale(db: Db, ctx: MerchantContext, input: CartInput) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  const hash = payloadHash(input);
  const prev = await findByOperation(db, ctx.shop.id, input.operationId);
  if (prev) {
    if (prev.payloadHash !== hash) throw new AppError("IDEMPOTENCY_MISMATCH");
    return saleDetail(db, ctx.shop.id, prev.id);
  }
  if (input.accountId) await sameShopAccount(db, ctx, input.accountId);
  const id = await db.transaction(async (tx) => {
    const cart = await priceCart(tx, ctx, input, new Date(), "merchant_app");
    return (await insertSale(tx, ctx, input, cart, { status: "draft", hash, source: "merchant_app", locationId: null })).id;
  });
  return saleDetail(db, ctx.shop.id, id);
}

export async function completeDraft(db: Db, ctx: MerchantContext, saleId: string, tender: TenderInput) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  if (tender.cashSessionId) await requireFeature(db, ctx, "cash");
  const inventoryOn = (await commerceState(db, ctx.shop.merchantId, ctx.shop.id)).some((s) => s.feature === "inventory" && s.usable);
  try {
    const r = await db.transaction(async (tx) => {
      const [draft] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.shopId, ctx.shop.id))).limit(1).for("update");
      if (!draft) throw new AppError("NOT_FOUND");
      if (draft.status !== "draft") throw new AppError("INVALID_STATE", { status: draft.status });
      const loc = inventoryOn ? await shopLocation(tx, ctx) : null;
      const confirmed = await transition(tx, ctx, saleId, "draft", "confirmed", { locationId: loc?.id ?? null });
      const lines = await tx.select({ productId: saleLines.productId, qtyMilli: saleLines.qtyMilli, trackStock: sql<boolean>`coalesce(${products.trackStock}, false)` }).from(saleLines).leftJoin(products, eq(products.id, saleLines.productId)).where(eq(saleLines.saleId, saleId));
      return settle(tx, ctx, confirmed, lines, tender, "merchant_app", inventoryOn);
    });
    return { ...(await saleDetail(db, ctx.shop.id, r.sale.id)), balanceAfterMinor: r.balanceAfterMinor, replayed: false };
  } catch (e) {
    await auditRejection(db, ctx, `draft:${saleId}`, e);
    throw e;
  }
}

/** Only a draft (or a confirmed sale that was never settled) can be cancelled. Completed sales are returned. */
export async function cancelSale(db: Db, ctx: MerchantContext, saleId: string, reason: string) {
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.shopId, ctx.shop.id))).limit(1).for("update");
    if (!s) throw new AppError("NOT_FOUND");
    const done = await transition(tx, ctx, saleId, s.status, "cancelled", { cancelledAt: new Date() }, reason?.slice(0, 200));
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.sale_cancelled", entityType: "sale", entityId: saleId, requestId: ctx.requestId, metadata: { from: s.status, reason: reason?.slice(0, 200) ?? null } });
    await emit(tx, { shopId: ctx.shop.id, type: "SaleCancelled", aggregateType: "sale", aggregateId: saleId, payload: { saleId, from: s.status } });
    return { id: done.id, status: done.status };
  });
}

// ---------------------------------------------------------------- returns (§43–§44)

/**
 * A return, full or partial. The refund goes FIRST to the customer's debt for
 * this sale (only what is still owed on it and never below the account's
 * current balance: no prepaid credit, D-11), the rest in cash. The debt part is
 * a correction posted by the ledger service (`reverseTransaction`, internal
 * reason `sale_return`): the sale's credit is reversed and, if part of it is
 * still owed, replaced by a new credit for that remainder. Commerce never
 * touches the balance itself. Stock comes back (RETURN), or is recorded as
 * returned then damaged when it cannot be resold.
 */
export async function returnSale(db: Db, ctx: MerchantContext, saleId: string, input: { operationId: string; lines: { saleLineId: string; qtyMilli: number }[]; reason: ReturnReason; restock: boolean; cashSessionId?: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.return");
  const [prev] = await db.select().from(saleReturns).where(and(eq(saleReturns.shopId, ctx.shop.id), eq(saleReturns.clientOperationId, input.operationId))).limit(1);
  if (prev) {
    if (prev.saleId !== saleId) throw new AppError("IDEMPOTENCY_MISMATCH");
    return { ...(await saleDetail(db, ctx.shop.id, saleId)), returnId: prev.id, replayed: true };
  }
  if (!input.lines.length || input.lines.length > 100) throw new AppError("VALIDATION", { fields: { lines: "1_100" } });
  if (input.cashSessionId) await requireFeature(db, ctx, "cash");
  const inventoryOn = (await commerceState(db, ctx.shop.merchantId, ctx.shop.id)).some((s) => s.feature === "inventory" && s.usable);
  const id = await db.transaction(async (tx) => {
    const [sale] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.shopId, ctx.shop.id))).limit(1).for("update");
    if (!sale) throw new AppError("NOT_FOUND");
    if (sale.status !== "completed" && sale.status !== "partially_returned") throw new AppError("INVALID_STATE", { status: sale.status });
    const all = await tx.select().from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(asc(saleLines.lineNo));
    const returnedAmounts = await tx.select({ lineId: saleReturnLines.saleLineId, amount: sql<string>`sum(${saleReturnLines.amountMinor})` }).from(saleReturnLines).where(inArray(saleReturnLines.saleLineId, all.map((l) => l.id))).groupBy(saleReturnLines.saleLineId);
    const already = new Map(returnedAmounts.map((r) => [r.lineId, Number(r.amount)]));
    const seen = new Set<string>();
    const picked = input.lines.map((r) => {
      const line = all.find((l) => l.id === r.saleLineId);
      if (!line || seen.has(r.saleLineId)) throw new AppError("VALIDATION", { fields: { saleLineId: "unknown_or_repeated" } });
      seen.add(r.saleLineId);
      const left = line.qtyMilli - line.returnedQtyMilli;
      if (!Number.isSafeInteger(r.qtyMilli) || r.qtyMilli <= 0 || r.qtyMilli > left) throw new AppError("VALIDATION", { fields: { qtyMilli: "exceeds_remaining" }, remainingMilli: left });
      // The last units returned take whatever is left of the line total, so rounding never leaks.
      const amount = r.qtyMilli === left ? line.lineTotalMinor - (already.get(line.id) ?? 0) : mulDiv(line.lineTotalMinor, r.qtyMilli, line.qtyMilli);
      return { line, qty: r.qtyMilli, amount };
    });
    const total = picked.reduce((s, p) => s + p.amount, 0);
    if (total <= 0) throw new AppError("VALIDATION", { fields: { lines: "zero_value" } });

    // Debt first, bounded by what is still owed on this sale and by the account balance.
    const [{ reduced } = { reduced: "0" }] = await tx.select({ reduced: sql<string>`coalesce(sum(${saleReturns.creditReducedMinor}), 0)` }).from(saleReturns).where(eq(saleReturns.saleId, saleId));
    const creditLeft = sale.creditMinor - Number(reduced);
    let balance = 0;
    if (creditLeft > 0 && sale.accountId && sale.creditTransactionId) {
      const [a] = await tx.select({ b: customerAccounts.balanceMinor }).from(customerAccounts).where(eq(customerAccounts.id, sale.accountId));
      balance = a?.b ?? 0;
    }
    const creditPart = Math.max(0, Math.min(total, creditLeft, balance));
    const cashPart = total - creditPart;

    // The ledger service posts the debt correction (and checks permission, lock, balance and chain itself).
    let ledgerReversalId: string | null = null;
    let ledgerReplacementId: string | null = null;
    if (creditPart > 0) {
      const remaining = creditLeft - creditPart;
      const r = await reverseTransaction(tx as unknown as Db, ctx, sale.creditTransactionId!, { reason: "sale_return", comment: `return ${sale.receiptNumber}`, operationId: `${input.operationId}:credit`, replacementAmountMinor: remaining > 0 ? remaining : undefined });
      ledgerReversalId = r.transaction.id;
      ledgerReplacementId = r.replacement?.id ?? null;
    }
    const [ret] = await tx
      .insert(saleReturns)
      .values({ saleId, shopId: ctx.shop.id, clientOperationId: input.operationId, reason: input.reason, restock: input.restock, totalMinor: total, creditReducedMinor: creditPart, cashRefundedMinor: cashPart, ledgerReversalId, ledgerReplacementId, cashSessionId: input.cashSessionId ?? null, createdBy: ctx.userId })
      .returning();
    await tx.insert(saleReturnLines).values(picked.map((p) => ({ returnId: ret!.id, saleLineId: p.line.id, qtyMilli: p.qty, amountMinor: p.amount })));
    for (const p of picked) await tx.update(saleLines).set({ returnedQtyMilli: p.line.returnedQtyMilli + p.qty }).where(eq(saleLines.id, p.line.id));
    if (cashPart > 0 && input.cashSessionId) await recordCashMovement(tx, ctx, { sessionId: input.cashSessionId, type: "refund", amountMinor: cashPart, operationId: `return:${ret!.id}`, returnId: ret!.id, saleId });

    if (inventoryOn && sale.locationId) {
      const tracked = picked.filter((p) => p.line.productId);
      const ps = tracked.length ? await tx.select({ id: products.id, track: products.trackStock }).from(products).where(inArray(products.id, tracked.map((p) => p.line.productId!))) : [];
      for (const p of tracked) {
        if (!ps.find((x) => x.id === p.line.productId)?.track) continue;
        await applyMovement(tx, { merchantId: ctx.shop.merchantId, locationId: sale.locationId, productId: p.line.productId!, type: "RETURN", qtyMilli: p.qty, sourceType: "sale_return", sourceId: ret!.id, operationId: `return:${ret!.id}:${p.line.id}`, actorUserId: ctx.userId, reason: input.reason, guardNegative: false });
        if (!input.restock) await applyMovement(tx, { merchantId: ctx.shop.merchantId, locationId: sale.locationId, productId: p.line.productId!, type: "DAMAGE", qtyMilli: -p.qty, sourceType: "sale_return", sourceId: ret!.id, operationId: `return:${ret!.id}:${p.line.id}:damage`, actorUserId: ctx.userId, reason: `not resellable: ${input.reason}`, guardNegative: false });
      }
    }
    const fully = all.every((l) => l.qtyMilli === l.returnedQtyMilli + (picked.find((p) => p.line.id === l.id)?.qty ?? 0));
    await transition(tx, ctx, saleId, sale.status, fully ? "returned" : "partially_returned", { returnedMinor: sale.returnedMinor + total, ...(creditPart > 0 ? { creditTransactionId: ledgerReplacementId } : {}) }, input.reason);
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.sale_returned", entityType: "sale", entityId: saleId, requestId: ctx.requestId, metadata: { returnId: ret!.id, totalMinor: total, creditReducedMinor: creditPart, cashRefundedMinor: cashPart, restock: input.restock, reason: input.reason, full: fully } });
    await emit(tx, { shopId: ctx.shop.id, type: "SaleReturned", aggregateType: "sale", aggregateId: saleId, payload: { saleId, returnId: ret!.id, totalMinor: total, creditReducedMinor: creditPart, cashRefundedMinor: cashPart, full: fully } });
    return ret!.id;
  });
  return { ...(await saleDetail(db, ctx.shop.id, saleId)), returnId: id, replayed: false };
}

// ---------------------------------------------------------------- reads and receipts (§25)

export async function saleDetail(db: Executor, shopId: string, saleId: string) {
  const [s] = await db.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.shopId, shopId))).limit(1);
  if (!s) throw new AppError("NOT_FOUND");
  const [lines, tenders, returns, events] = await Promise.all([
    db.select().from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(asc(saleLines.lineNo)),
    db.select().from(saleTenders).where(eq(saleTenders.saleId, saleId)),
    db.select().from(saleReturns).where(eq(saleReturns.saleId, saleId)).orderBy(asc(saleReturns.createdAt)),
    db.select().from(saleStatusEvents).where(eq(saleStatusEvents.saleId, saleId)).orderBy(asc(saleStatusEvents.createdAt)),
  ]);
  return {
    id: s.id,
    receiptNumber: s.receiptNumber,
    status: s.status,
    accountId: s.accountId,
    subtotalMinor: s.subtotalMinor,
    discountMinor: s.discountMinor,
    taxMinor: s.taxMinor,
    totalMinor: s.totalMinor,
    cashMinor: s.cashMinor,
    creditMinor: s.creditMinor,
    returnedMinor: s.returnedMinor,
    currency: "MAD" as const,
    source: s.source,
    channel: s.channel,
    createdAt: s.createdAt.toISOString(),
    completedAt: s.completedAt?.toISOString() ?? null,
    lines: lines.map((l) => ({ id: l.id, lineNo: l.lineNo, productId: l.productId, name: l.name, sku: l.sku, unit: l.unit, qtyMilli: l.qtyMilli, unitPriceMinor: l.unitPriceMinor, priceSource: l.priceSource, discountMinor: l.discountMinor, discountSource: l.discountSource, taxRateBp: l.taxRateBp, taxMinor: l.taxMinor, lineTotalMinor: l.lineTotalMinor, returnedQtyMilli: l.returnedQtyMilli })),
    tenders: tenders.map((t) => ({ method: t.method, amountMinor: t.amountMinor, ledgerTransactionId: t.ledgerTransactionId, cashSaleId: t.cashSaleId })),
    returns: returns.map((r) => ({ id: r.id, totalMinor: r.totalMinor, creditReducedMinor: r.creditReducedMinor, cashRefundedMinor: r.cashRefundedMinor, reason: r.reason, restock: r.restock, createdAt: r.createdAt.toISOString() })),
    history: events.map((e) => ({ from: e.fromStatus, to: e.toStatus, at: e.createdAt.toISOString(), reason: e.reason })),
  };
}

export async function getSale(db: Executor, ctx: MerchantContext, saleId: string) {
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  return saleDetail(db, ctx.shop.id, saleId);
}

export async function listSales(db: Executor, ctx: MerchantContext, q: { status?: SaleStatus; accountId?: string; before?: string; limit?: number }) {
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  const limit = Math.min(Math.max(q.limit ?? 30, 1), 100);
  const before = q.before ? new Date(q.before) : null;
  return db
    .select({ id: sales.id, receiptNumber: sales.receiptNumber, status: sales.status, totalMinor: sales.totalMinor, cashMinor: sales.cashMinor, creditMinor: sales.creditMinor, returnedMinor: sales.returnedMinor, accountId: sales.accountId, customerName: customerAccounts.displayName, createdAt: sales.createdAt })
    .from(sales)
    .leftJoin(customerAccounts, eq(customerAccounts.id, sales.accountId))
    .where(and(eq(sales.shopId, ctx.shop.id), q.status ? eq(sales.status, q.status) : undefined, q.accountId ? eq(sales.accountId, q.accountId) : undefined, before && !Number.isNaN(before.getTime()) ? sql`${sales.createdAt} < ${before}` : undefined))
    .orderBy(desc(sales.createdAt))
    .limit(limit);
}

/**
 * Receipt built only from authoritative records: the sale and its lines, the
 * tenders, and for credit the ledger row's own balance_after (never a
 * recomputed balance).
 */
export async function saleReceipt(db: Executor, ctx: MerchantContext, saleId: string) {
  await requireFeature(db, ctx, "pos");
  await requirePermission(db, ctx, "sale.create");
  const d = await saleDetail(db, ctx.shop.id, saleId);
  const [shop] = await db.select({ name: shops.name, area: shops.addressArea, merchant: merchants.businessName }).from(shops).innerJoin(merchants, eq(merchants.id, shops.merchantId)).where(eq(shops.id, ctx.shop.id)).limit(1);
  const creditTx = d.tenders.find((t) => t.method === "credit")?.ledgerTransactionId;
  const [ledger] = creditTx ? await db.select({ reference: ledgerTransactions.reference, balanceAfterMinor: ledgerTransactions.balanceAfterMinor }).from(ledgerTransactions).where(eq(ledgerTransactions.id, creditTx)).limit(1) : [];
  const [account] = d.accountId ? await db.select({ name: customerAccounts.displayName }).from(customerAccounts).where(eq(customerAccounts.id, d.accountId)).limit(1) : [];
  const [cash] = d.tenders.some((t) => t.method === "cash") ? await db.select({ id: cashSales.id }).from(cashSales).where(eq(cashSales.id, d.tenders.find((t) => t.method === "cash")!.cashSaleId!)).limit(1) : [];
  return {
    receiptNumber: d.receiptNumber,
    merchant: shop?.merchant ?? null,
    shop: shop?.name ?? ctx.shop.name,
    area: shop?.area ?? null,
    date: d.completedAt ?? d.createdAt,
    customer: account?.name ?? null,
    lines: d.lines.map((l) => ({ name: l.name, qtyMilli: l.qtyMilli, unit: l.unit, unitPriceMinor: l.unitPriceMinor, discountMinor: l.discountMinor, lineTotalMinor: l.lineTotalMinor })),
    subtotalMinor: d.subtotalMinor,
    discountMinor: d.discountMinor,
    taxMinor: d.taxMinor,
    totalMinor: d.totalMinor,
    cashMinor: d.cashMinor,
    creditMinor: d.creditMinor,
    creditReference: ledger?.reference ?? null,
    /** The balance right after this sale's credit, from the ledger row (only when there was credit). */
    balanceAfterMinor: ledger?.balanceAfterMinor ?? null,
    cashRecorded: Boolean(cash),
    returnedMinor: d.returnedMinor,
    status: d.status,
    currency: "MAD" as const,
  };
}
