import "server-only";
import { and, asc, eq, gt, ilike, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { foldName } from "@/lib/search";
import type { Db, Executor } from "../db/client";
import { productCategories, productPrices, products, promotions, type ProductUnit } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { newReference } from "../secret";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { commerceState } from "./config";

/**
 * Product catalog (Phase 20 §6–§9). Products belong to the ORGANIZATION
 * (`merchant_id`): every shop of a merchant sells the same catalog; a shop may
 * have its own price. SKU and barcode are unique per organization, never
 * globally (two merchants may both have SKU "SUCRE-1KG").
 *
 * Prices live only in `product_prices` (insert-only, versioned). Nothing else
 * in the application stores or computes a product price: `resolvePrices` is
 * the single resolver, used by the POS, orders and reports.
 */

/** The catalog is available when POS or inventory is usable in this shop. */
export async function requireCatalog(db: Executor, ctx: MerchantContext) {
  const s = await commerceState(db, ctx.shop.merchantId, ctx.shop.id);
  if (!s.some((x) => (x.feature === "pos" || x.feature === "inventory") && x.usable)) throw new AppError("FORBIDDEN", { reason: "feature_not_active", feature: "pos" });
}

export interface ProductInput {
  name: string;
  sku?: string;
  barcode?: string | null;
  description?: string | null;
  categoryId?: string | null;
  unit?: ProductUnit;
  taxRateBp?: number;
  costMinor?: number | null;
  trackStock?: boolean;
  lowStockMilli?: number | null;
  overstockMilli?: number | null;
  variantOf?: string | null;
  variantLabel?: string | null;
  imageUrl?: string | null;
  /** Organization price, effective now. Optional at creation (a product can be priced later). */
  priceMinor?: number;
}

export type ProductView = ReturnType<typeof productView>;
function productView(p: typeof products.$inferSelect) {
  return {
    id: p.id,
    sku: p.sku,
    barcode: p.barcode,
    name: p.name,
    description: p.description,
    categoryId: p.categoryId,
    unit: p.unit,
    taxRateBp: p.taxRateBp,
    costMinor: p.costMinor,
    trackStock: p.trackStock,
    lowStockMilli: p.lowStockMilli,
    overstockMilli: p.overstockMilli,
    status: p.status,
    variantOf: p.variantOf,
    variantLabel: p.variantLabel,
    imageUrl: p.imageUrl,
  };
}

async function sameMerchantProduct(db: Executor, merchantId: string, id: string) {
  const [p] = await db.select().from(products).where(and(eq(products.id, id), eq(products.merchantId, merchantId))).limit(1);
  // Same answer for "does not exist" and "belongs to another organization" (no IDOR oracle).
  if (!p) throw new AppError("NOT_FOUND");
  return p;
}

function uniqueToField(e: unknown): AppError | null {
  if (isUniqueViolation(e, "products_sku_uq")) return new AppError("CONFLICT", { fields: { sku: "taken" } });
  if (isUniqueViolation(e, "products_barcode_uq")) return new AppError("CONFLICT", { fields: { barcode: "taken" } });
  if (isUniqueViolation(e, "product_categories_name_uq")) return new AppError("CONFLICT", { fields: { name: "taken" } });
  return null;
}

export async function createCategory(db: Db, ctx: MerchantContext, name: string) {
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.manage");
  try {
    const [c] = await db.insert(productCategories).values({ merchantId: ctx.shop.merchantId, name: name.trim() }).returning();
    return { id: c!.id, name: c!.name };
  } catch (e) {
    throw uniqueToField(e) ?? e;
  }
}

export async function listCategories(db: Executor, ctx: MerchantContext) {
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.read");
  return db
    .select({ id: productCategories.id, name: productCategories.name })
    .from(productCategories)
    .where(and(eq(productCategories.merchantId, ctx.shop.merchantId), eq(productCategories.status, "active")))
    .orderBy(asc(productCategories.name))
    .limit(200);
}

export async function createProduct(db: Db, ctx: MerchantContext, input: ProductInput) {
  requireActiveShop(ctx);
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.manage");
  if (input.variantOf) await sameMerchantProduct(db, ctx.shop.merchantId, input.variantOf);
  const sku = input.sku?.trim() || newReference("P").replace("-", "");
  try {
    return await db.transaction(async (tx) => {
      const [p] = await tx
        .insert(products)
        .values({
          merchantId: ctx.shop.merchantId,
          sku,
          barcode: input.barcode?.trim() || null,
          name: input.name.trim(),
          nameSearch: foldName(input.name),
          description: input.description ?? null,
          categoryId: input.categoryId ?? null,
          unit: input.unit ?? "piece",
          taxRateBp: input.taxRateBp ?? 0,
          costMinor: input.costMinor ?? null,
          trackStock: input.trackStock ?? true,
          lowStockMilli: input.lowStockMilli ?? null,
          overstockMilli: input.overstockMilli ?? null,
          variantOf: input.variantOf ?? null,
          variantLabel: input.variantLabel ?? null,
          imageUrl: input.imageUrl ?? null,
          createdBy: ctx.userId,
        })
        .returning();
      if (input.priceMinor !== undefined) await insertPrice(tx, ctx, p!.id, { priceMinor: input.priceMinor, scope: "organization", kind: "regular", reason: "initial" });
      await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.product_created", entityType: "product", entityId: p!.id, requestId: ctx.requestId, metadata: { sku: p!.sku, barcode: p!.barcode, priceMinor: input.priceMinor ?? null } });
      await emit(tx, { shopId: ctx.shop.id, type: "ProductCreated", aggregateType: "product", aggregateId: p!.id, payload: { productId: p!.id, sku: p!.sku, merchantId: ctx.shop.merchantId } });
      return productView(p!);
    });
  } catch (e) {
    throw uniqueToField(e) ?? e;
  }
}

const EDITABLE = ["name", "barcode", "description", "categoryId", "unit", "taxRateBp", "costMinor", "trackStock", "lowStockMilli", "overstockMilli", "variantLabel", "imageUrl"] as const;

export async function updateProduct(db: Db, ctx: MerchantContext, id: string, patch: Partial<Pick<ProductInput, (typeof EDITABLE)[number]>> & { status?: "active" | "archived" }) {
  requireActiveShop(ctx);
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.manage");
  const before = await sameMerchantProduct(db, ctx.shop.merchantId, id);
  const set: Partial<typeof products.$inferInsert> = { updatedAt: new Date() };
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of [...EDITABLE, "status"] as const) {
    if (patch[k] === undefined) continue;
    const to = k === "barcode" ? (patch.barcode?.trim() || null) : patch[k];
    if ((before as Record<string, unknown>)[k] === to) continue;
    (set as Record<string, unknown>)[k] = to;
    changes[k] = { from: (before as Record<string, unknown>)[k], to };
  }
  if (set.name) set.nameSearch = foldName(set.name);
  // Unit changes would reinterpret every stock quantity recorded so far: refused once stock exists.
  if (changes.unit) {
    const [m] = await db.execute(sql`select 1 from inventory_movements where product_id = ${id} limit 1`).then((r) => (r as unknown as { rows: unknown[] }).rows);
    if (m) throw new AppError("INVALID_STATE", { reason: "unit_locked_by_stock_history" });
  }
  if (!Object.keys(changes).length) return productView(before);
  try {
    return await db.transaction(async (tx) => {
      const [p] = await tx.update(products).set(set).where(and(eq(products.id, id), eq(products.merchantId, ctx.shop.merchantId))).returning();
      await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.product_updated", entityType: "product", entityId: id, requestId: ctx.requestId, metadata: { changes } });
      await emit(tx, { shopId: ctx.shop.id, type: "ProductUpdated", aggregateType: "product", aggregateId: id, payload: { productId: id, fields: Object.keys(changes) } });
      return productView(p!);
    });
  } catch (e) {
    throw uniqueToField(e) ?? e;
  }
}

// ---------------------------------------------------------------- prices (§8–§9)

async function insertPrice(tx: Executor, ctx: MerchantContext, productId: string, p: { priceMinor: number; scope: "organization" | "shop"; kind: "regular" | "promo"; effectiveFrom?: Date; effectiveTo?: Date | null; reason?: string }) {
  if (!Number.isSafeInteger(p.priceMinor) || p.priceMinor <= 0 || p.priceMinor > 100_000_000) throw new AppError("VALIDATION", { fields: { priceMinor: "positive_integer" } });
  if (p.kind === "promo" && !p.effectiveTo) throw new AppError("VALIDATION", { fields: { effectiveTo: "required_for_promo" } });
  const [row] = await tx
    .insert(productPrices)
    .values({
      merchantId: ctx.shop.merchantId,
      productId,
      shopId: p.scope === "shop" ? ctx.shop.id : null,
      kind: p.kind,
      priceMinor: p.priceMinor,
      effectiveFrom: p.effectiveFrom ?? new Date(),
      effectiveTo: p.effectiveTo ?? null,
      reason: p.reason ?? null,
      createdBy: ctx.userId,
    })
    .returning();
  return row!;
}

/** A new price version. The previous one stays in history; past sales keep the price they were sold at. */
export async function setPrice(db: Db, ctx: MerchantContext, productId: string, input: { priceMinor: number; scope: "organization" | "shop"; kind?: "regular" | "promo"; effectiveFrom?: string; effectiveTo?: string; reason?: string }) {
  requireActiveShop(ctx);
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.manage");
  // An organization price affects every shop: owner only. A shop price: manager or owner of that shop.
  if (input.scope === "organization") await requirePermission(db, ctx, "shop.settings");
  await sameMerchantProduct(db, ctx.shop.merchantId, productId);
  const from = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
  const to = input.effectiveTo ? new Date(input.effectiveTo) : null;
  if (Number.isNaN(from.getTime()) || (to && Number.isNaN(to.getTime()))) throw new AppError("VALIDATION", { fields: { effectiveFrom: "invalid" } });
  const before = (await resolvePrices(db, ctx.shop.id, [productId], from)).get(productId) ?? null;
  return db.transaction(async (tx) => {
    const row = await insertPrice(tx, ctx, productId, { priceMinor: input.priceMinor, scope: input.scope, kind: input.kind ?? "regular", effectiveFrom: from, effectiveTo: to, reason: input.reason });
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.price_set", entityType: "product", entityId: productId, requestId: ctx.requestId, metadata: { priceId: row.id, scope: input.scope, kind: row.kind, priceMinor: row.priceMinor, previousMinor: before?.priceMinor ?? null, effectiveFrom: row.effectiveFrom.toISOString(), effectiveTo: row.effectiveTo?.toISOString() ?? null } });
    await emit(tx, { shopId: ctx.shop.id, type: "PriceChanged", aggregateType: "product", aggregateId: productId, payload: { productId, priceId: row.id, scope: input.scope, kind: row.kind, priceMinor: row.priceMinor, effectiveFrom: row.effectiveFrom.toISOString() } });
    return { id: row.id, priceMinor: row.priceMinor, scope: input.scope, kind: row.kind, effectiveFrom: row.effectiveFrom.toISOString(), effectiveTo: row.effectiveTo?.toISOString() ?? null };
  });
}

export interface ResolvedPrice {
  priceId: string;
  priceMinor: number;
  scope: "shop" | "organization";
  kind: "regular" | "promo";
}

/**
 * THE price resolver. For each product, the price in force at `at` for this
 * shop: shop promo > shop regular > organization promo > organization regular;
 * within a level the latest effective version wins.
 */
export async function resolvePrices(db: Executor, shopId: string, productIds: string[], at: Date = new Date()): Promise<Map<string, ResolvedPrice>> {
  const ids = [...new Set(productIds)];
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: productPrices.id, productId: productPrices.productId, shopId: productPrices.shopId, kind: productPrices.kind, priceMinor: productPrices.priceMinor, effectiveFrom: productPrices.effectiveFrom, createdAt: productPrices.createdAt })
    .from(productPrices)
    .where(and(inArray(productPrices.productId, ids), or(isNull(productPrices.shopId), eq(productPrices.shopId, shopId)), lte(productPrices.effectiveFrom, at), or(isNull(productPrices.effectiveTo), gt(productPrices.effectiveTo, at))));
  const rank = (r: (typeof rows)[number]) => (r.shopId ? 2 : 0) + (r.kind === "promo" ? 1 : 0);
  const best = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const b = best.get(r.productId);
    if (!b || rank(r) > rank(b) || (rank(r) === rank(b) && (r.effectiveFrom > b.effectiveFrom || (r.effectiveFrom.getTime() === b.effectiveFrom.getTime() && r.createdAt > b.createdAt)))) best.set(r.productId, r);
  }
  return new Map([...best].map(([k, r]) => [k, { priceId: r.id, priceMinor: r.priceMinor, scope: r.shopId ? "shop" : "organization", kind: r.kind }]));
}

export async function priceHistory(db: Executor, ctx: MerchantContext, productId: string) {
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.read");
  await sameMerchantProduct(db, ctx.shop.merchantId, productId);
  return db
    .select({ id: productPrices.id, shopId: productPrices.shopId, kind: productPrices.kind, priceMinor: productPrices.priceMinor, effectiveFrom: productPrices.effectiveFrom, effectiveTo: productPrices.effectiveTo, reason: productPrices.reason, createdAt: productPrices.createdAt })
    .from(productPrices)
    .where(and(eq(productPrices.productId, productId), or(isNull(productPrices.shopId), eq(productPrices.shopId, ctx.shop.id))))
    .orderBy(sql`${productPrices.effectiveFrom} desc`)
    .limit(100);
}

// ---------------------------------------------------------------- search and lookup (§24, §83)

/**
 * Scoped product search: name (folded, prefix of any word), SKU, barcode,
 * category. Always bounded (≤ 50). Returns the price in force in this shop.
 */
export async function searchProducts(db: Executor, ctx: MerchantContext, q: { text?: string; categoryId?: string; includeArchived?: boolean; limit?: number; after?: string }) {
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.read");
  const limit = Math.min(Math.max(q.limit ?? 30, 1), 50);
  const text = q.text?.trim() ?? "";
  const folded = foldName(text);
  const conds = [eq(products.merchantId, ctx.shop.merchantId)];
  if (!q.includeArchived) conds.push(eq(products.status, "active"));
  if (q.categoryId) conds.push(eq(products.categoryId, q.categoryId));
  if (q.after) conds.push(gt(products.nameSearch, q.after));
  if (text) {
    const like = folded.replace(/[\\%_]/g, (c) => `\\${c}`);
    conds.push(or(ilike(products.nameSearch, `${like}%`), ilike(products.nameSearch, `% ${like}%`), sql`lower(${products.sku}) = lower(${text})`, eq(products.barcode, text))!);
  }
  const rows = await db.select().from(products).where(and(...conds)).orderBy(asc(products.nameSearch), asc(products.id)).limit(limit);
  const prices = await resolvePrices(db, ctx.shop.id, rows.map((r) => r.id));
  return rows.map((r) => ({ ...productView(r), price: prices.get(r.id) ?? null }));
}

/** Exact barcode / SKU lookup for the scanner (§24). Same NOT_FOUND for unknown and other-organization codes. */
export async function lookupCode(db: Executor, ctx: MerchantContext, code: string) {
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.read");
  const c = code.trim();
  if (!c || c.length > 64) throw new AppError("NOT_FOUND");
  const [p] = await db
    .select()
    .from(products)
    .where(and(eq(products.merchantId, ctx.shop.merchantId), eq(products.status, "active"), or(eq(products.barcode, c), sql`lower(${products.sku}) = lower(${c})`)))
    .limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  const price = (await resolvePrices(db, ctx.shop.id, [p.id])).get(p.id) ?? null;
  return { ...productView(p), price };
}

export async function getProduct(db: Executor, ctx: MerchantContext, id: string) {
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.read");
  const p = await sameMerchantProduct(db, ctx.shop.merchantId, id);
  const price = (await resolvePrices(db, ctx.shop.id, [p.id])).get(p.id) ?? null;
  return { ...productView(p), price };
}

// ---------------------------------------------------------------- promotions (§45–§46)

export interface PromotionInput {
  name: string;
  kind: "percent_cart" | "amount_cart" | "percent_product";
  percentBp?: number;
  amountMinor?: number;
  productIds?: string[];
  minSubtotalMinor?: number;
  startsAt: string;
  endsAt: string;
  usageLimit?: number | null;
  scope: "organization" | "shop";
}

export async function createPromotion(db: Db, ctx: MerchantContext, input: PromotionInput) {
  requireActiveShop(ctx);
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.manage");
  if (input.scope === "organization") await requirePermission(db, ctx, "shop.settings");
  const ids = [...new Set(input.productIds ?? [])];
  if (input.kind === "percent_product" && !ids.length) throw new AppError("VALIDATION", { fields: { productIds: "required" } });
  if (ids.length) {
    const n = await db.select({ id: products.id }).from(products).where(and(inArray(products.id, ids), eq(products.merchantId, ctx.shop.merchantId)));
    if (n.length !== ids.length) throw new AppError("NOT_FOUND");
  }
  const startsAt = new Date(input.startsAt);
  const endsAt = new Date(input.endsAt);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) throw new AppError("VALIDATION", { fields: { endsAt: "after_start" } });
  return db.transaction(async (tx) => {
    const [p] = await tx
      .insert(promotions)
      .values({
        merchantId: ctx.shop.merchantId,
        shopId: input.scope === "shop" ? ctx.shop.id : null,
        name: input.name.trim(),
        kind: input.kind,
        percentBp: input.kind === "amount_cart" ? null : (input.percentBp ?? null),
        amountMinor: input.kind === "amount_cart" ? (input.amountMinor ?? null) : null,
        productIds: ids,
        minSubtotalMinor: input.minSubtotalMinor ?? 0,
        startsAt,
        endsAt,
        usageLimit: input.usageLimit ?? null,
        createdBy: ctx.userId,
      })
      .returning();
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.promotion_created", entityType: "promotion", entityId: p!.id, requestId: ctx.requestId, metadata: { kind: p!.kind, percentBp: p!.percentBp, amountMinor: p!.amountMinor, scope: input.scope, startsAt: p!.startsAt.toISOString(), endsAt: p!.endsAt.toISOString(), usageLimit: p!.usageLimit } });
    return p!;
  });
}

export async function endPromotion(db: Db, ctx: MerchantContext, id: string) {
  await requireCatalog(db, ctx);
  await requirePermission(db, ctx, "catalog.manage");
  const [p] = await db.update(promotions).set({ status: "ended" }).where(and(eq(promotions.id, id), eq(promotions.merchantId, ctx.shop.merchantId), or(isNull(promotions.shopId), eq(promotions.shopId, ctx.shop.id)))).returning();
  if (!p) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.promotion_ended", entityType: "promotion", entityId: id, requestId: ctx.requestId });
  return { id, status: "ended" as const };
}

/** Promotions a cashier may apply now in this shop (the POS lists them; values come from here, never from the client). */
export async function activePromotions(db: Executor, ctx: MerchantContext, at = new Date()) {
  return db
    .select()
    .from(promotions)
    .where(and(eq(promotions.merchantId, ctx.shop.merchantId), eq(promotions.status, "active"), or(isNull(promotions.shopId), eq(promotions.shopId, ctx.shop.id)), lte(promotions.startsAt, at), gt(promotions.endsAt, at), sql`(${promotions.usageLimit} is null or ${promotions.uses} < ${promotions.usageLimit})`))
    .orderBy(asc(promotions.endsAt))
    .limit(20);
}
