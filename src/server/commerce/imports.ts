import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { foldName } from "@/lib/search";
import type { Db, Executor, Tx } from "../db/client";
import { commerceImports, inventoryMovements, productPrices, products, suppliers } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { requireFeature } from "./config";
import { applyMovement, shopLocation } from "./inventory";
import { assertQty, MILLI } from "./money";

/**
 * Controlled imports (Phase 20 §84–§87): products, suppliers, opening stock.
 * NEVER customers' balances or ledger rows: there is no ledger import.
 *
 *   upload (CSV) → validate → PREVIEW (errors, duplicates) → APPROVE (owner)
 *   → processed by the background job in chunks of 200 rows
 *
 * Each chunk is one transaction that applies its rows AND advances
 * `processed_rows`, so a crash resumes exactly where it stopped and a row is
 * never applied twice (opening stock also has a per-row operation id).
 * Existing products/suppliers are never overwritten: a row that matches one
 * is reported as a duplicate and skipped.
 */
export const IMPORT_MAX_ROWS = 5_000;
export const CHUNK = 200;
type Kind = "products" | "suppliers" | "opening_stock";

const COLUMNS: Record<Kind, string[]> = {
  products: ["sku", "name", "barcode", "unit", "price", "cost", "tax_rate_percent"],
  suppliers: ["name", "reference", "contact_name", "phone", "email", "lead_time_days"],
  opening_stock: ["sku", "quantity", "unit_cost"],
};

/** RFC 4180-style CSV (quotes, escaped quotes, CRLF). Comma or semicolon separator. */
export function parseCsv(text: string): string[][] {
  const sep = (text.split(/\r?\n/, 1)[0] ?? "").includes(";") && !(text.split(/\r?\n/, 1)[0] ?? "").includes(",") ? ";" : ",";
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endCell();
      out.push(row);
      row = [];
    } else cell += c;
  }
  if (cell || row.length) {
    endCell();
    out.push(row);
  }
  return out.filter((r) => r.some((x) => x.trim() !== ""));
}

/** "12,50" or "12.50" MAD → 1250 minor. Integers only, no floats touch amounts. */
function parseMoney(v: string): number | null {
  const m = /^\s*(\d{1,9})(?:[.,](\d{1,2}))?\s*$/.exec(v);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}
function parseQty(v: string): number | null {
  const m = /^\s*(\d{1,9})(?:[.,](\d{1,3}))?\s*$/.exec(v);
  if (!m) return null;
  return Number(m[1]) * MILLI + Number((m[2] ?? "0").padEnd(3, "0"));
}

type ImportError = { row: number; field: string; code: string };

export async function createImport(db: Db, ctx: MerchantContext, input: { kind: Kind; csv: string }) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, input.kind === "suppliers" ? "procurement" : "inventory");
  await requirePermission(db, ctx, input.kind === "suppliers" ? "purchase.create" : "catalog.manage");
  if (input.csv.length > 2_000_000) throw new AppError("VALIDATION", { fields: { csv: "too_large" } });
  const table = parseCsv(input.csv);
  const header = (table.shift() ?? []).map((h) => h.trim().toLowerCase());
  const cols = COLUMNS[input.kind];
  if (!cols.every((c, i) => header[i] === c) && !cols.filter((c) => !["barcode", "cost", "tax_rate_percent", "reference", "contact_name", "phone", "email", "lead_time_days", "unit_cost", "unit"].includes(c)).every((c) => header.includes(c))) {
    throw new AppError("VALIDATION", { fields: { csv: "header" }, expected: cols });
  }
  if (table.length < 1 || table.length > IMPORT_MAX_ROWS) throw new AppError("VALIDATION", { fields: { csv: "rows_1_5000" } });
  const at = (r: string[], c: string) => (header.indexOf(c) >= 0 ? (r[header.indexOf(c)] ?? "").trim() : "");
  const errors: ImportError[] = [];
  const duplicates: { row: number; key: string }[] = [];
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();

  if (input.kind === "products") {
    const skus = table.map((r) => at(r, "sku").toLowerCase()).filter(Boolean);
    const existing = new Set((skus.length ? await db.select({ sku: products.sku }).from(products).where(and(eq(products.merchantId, ctx.shop.merchantId), inArray(sql`lower(${products.sku})`, skus))) : []).map((x) => x.sku.toLowerCase()));
    table.forEach((r, i) => {
      const n = i + 2;
      const sku = at(r, "sku"), name = at(r, "name"), unit = at(r, "unit") || "piece";
      const price = parseMoney(at(r, "price"));
      const cost = at(r, "cost") ? parseMoney(at(r, "cost")) : null;
      const tax = at(r, "tax_rate_percent") ? Number(at(r, "tax_rate_percent").replace(",", ".")) : 0;
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(sku)) return errors.push({ row: n, field: "sku", code: "invalid" });
      if (!name || name.length > 120) return errors.push({ row: n, field: "name", code: "required" });
      if (!["piece", "pack", "box", "kg", "g", "l", "ml", "m"].includes(unit)) return errors.push({ row: n, field: "unit", code: "invalid" });
      if (price === null || price <= 0) return errors.push({ row: n, field: "price", code: "invalid" });
      if (at(r, "cost") && cost === null) return errors.push({ row: n, field: "cost", code: "invalid" });
      if (!Number.isFinite(tax) || tax < 0 || tax > 100) return errors.push({ row: n, field: "tax_rate_percent", code: "invalid" });
      const barcode = at(r, "barcode");
      if (barcode && !/^[0-9A-Za-z-]{4,32}$/.test(barcode)) return errors.push({ row: n, field: "barcode", code: "invalid" });
      const key = sku.toLowerCase();
      if (seen.has(key) || existing.has(key)) return duplicates.push({ row: n, key: sku });
      seen.add(key);
      rows.push({ row: n, sku, name, unit, barcode: barcode || null, priceMinor: price, costMinor: cost, taxRateBp: Math.round(tax * 100) });
    });
  } else if (input.kind === "suppliers") {
    const existing = new Set((await db.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.merchantId, ctx.shop.merchantId))).map((s) => s.name.toLowerCase()));
    table.forEach((r, i) => {
      const n = i + 2;
      const name = at(r, "name");
      if (!name || name.length > 120) return errors.push({ row: n, field: "name", code: "required" });
      const lead = at(r, "lead_time_days");
      if (lead && !/^\d{1,3}$/.test(lead)) return errors.push({ row: n, field: "lead_time_days", code: "invalid" });
      const email = at(r, "email");
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return errors.push({ row: n, field: "email", code: "invalid" });
      const key = name.toLowerCase();
      if (seen.has(key) || existing.has(key)) return duplicates.push({ row: n, key: name });
      seen.add(key);
      rows.push({ row: n, name, reference: at(r, "reference") || null, contactName: at(r, "contact_name") || null, phone: at(r, "phone") || null, email: email || null, leadTimeDays: lead ? Number(lead) : null });
    });
  } else {
    const loc = await shopLocation(db, ctx);
    const skus = [...new Set(table.map((r) => at(r, "sku").toLowerCase()).filter(Boolean))];
    const ps = skus.length ? await db.select({ id: products.id, sku: products.sku, unit: products.unit }).from(products).where(and(eq(products.merchantId, ctx.shop.merchantId), inArray(sql`lower(${products.sku})`, skus))) : [];
    const moved = new Set((ps.length ? await db.selectDistinct({ p: inventoryMovements.productId }).from(inventoryMovements).where(and(eq(inventoryMovements.locationId, loc.id), inArray(inventoryMovements.productId, ps.map((p) => p.id)))) : []).map((m) => m.p));
    table.forEach((r, i) => {
      const n = i + 2;
      const p = ps.find((x) => x.sku.toLowerCase() === at(r, "sku").toLowerCase());
      if (!p) return errors.push({ row: n, field: "sku", code: "unknown_product" });
      const q = parseQty(at(r, "quantity"));
      if (q === null || q <= 0) return errors.push({ row: n, field: "quantity", code: "invalid" });
      try {
        assertQty(p.unit, q);
      } catch {
        return errors.push({ row: n, field: "quantity", code: "whole_units" });
      }
      const cost = at(r, "unit_cost") ? parseMoney(at(r, "unit_cost")) : null;
      if (at(r, "unit_cost") && cost === null) return errors.push({ row: n, field: "unit_cost", code: "invalid" });
      if (seen.has(p.id) || moved.has(p.id)) return duplicates.push({ row: n, key: p.sku });
      seen.add(p.id);
      rows.push({ row: n, productId: p.id, qtyMilli: q, unitCostMinor: cost });
    });
  }
  const fileHash = createHash("sha256").update(input.kind).update(input.csv).digest("hex");
  try {
    const [imp] = await db.insert(commerceImports).values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, kind: input.kind, fileHash, rows, errors, duplicates, totalRows: rows.length, createdBy: ctx.userId }).returning();
    await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.import_changed", entityType: "commerce_import", entityId: imp!.id, requestId: ctx.requestId, metadata: { kind: input.kind, status: "preview", valid: rows.length, errors: errors.length, duplicates: duplicates.length } });
    return importView(imp!);
  } catch (e) {
    if (isUniqueViolation(e, "commerce_imports_file_uq")) throw new AppError("CONFLICT", { reason: "same_file_already_imported" });
    throw e;
  }
}

function importView(i: typeof commerceImports.$inferSelect) {
  return { id: i.id, kind: i.kind, status: i.status, totalRows: i.totalRows, processedRows: i.processedRows, appliedRows: i.appliedRows, errors: i.errors.slice(0, 200), errorCount: i.errors.length, duplicates: i.duplicates.slice(0, 200), duplicateCount: i.duplicates.length, preview: i.rows.slice(0, 20), createdAt: i.createdAt };
}

export async function getImport(db: Executor, ctx: MerchantContext, id: string) {
  await requirePermission(db, ctx, "catalog.read");
  const [i] = await db.select().from(commerceImports).where(and(eq(commerceImports.id, id), eq(commerceImports.shopId, ctx.shop.id))).limit(1);
  if (!i) throw new AppError("NOT_FOUND");
  return importView(i);
}

/** The owner approves a previewed import (or cancels it). Nothing is applied before this. */
export async function decideImport(db: Db, ctx: MerchantContext, id: string, decision: "approved" | "cancelled") {
  await requirePermission(db, ctx, "shop.settings");
  const [i] = await db.update(commerceImports).set({ status: decision, approvedBy: decision === "approved" ? ctx.userId : null, updatedAt: new Date() }).where(and(eq(commerceImports.id, id), eq(commerceImports.shopId, ctx.shop.id), eq(commerceImports.status, "preview"))).returning();
  if (!i) throw new AppError("INVALID_STATE");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.import_changed", entityType: "commerce_import", entityId: id, requestId: ctx.requestId, metadata: { status: decision, rows: i.totalRows } });
  return importView(i);
}

/**
 * Background step: applies the next chunk of every approved/processing import.
 * The chunk and the progress counter commit together (resumable, idempotent).
 */
export async function processImports(db: Db, opts: { maxChunks?: number } = {}) {
  let chunks = 0;
  const pending = await db.select({ id: commerceImports.id }).from(commerceImports).where(inArray(commerceImports.status, ["approved", "processing"])).orderBy(asc(commerceImports.updatedAt)).limit(20);
  for (const { id } of pending) {
    while (chunks < (opts.maxChunks ?? 50)) {
      const done = await db.transaction(async (tx) => {
        const [i] = await tx.select().from(commerceImports).where(eq(commerceImports.id, id)).limit(1).for("update", { skipLocked: true });
        if (!i || (i.status !== "approved" && i.status !== "processing")) return true;
        const slice = i.rows.slice(i.processedRows, i.processedRows + CHUNK);
        let applied = 0;
        for (const r of slice) applied += (await applyRow(tx, i, r)) ? 1 : 0;
        const processed = i.processedRows + slice.length;
        const complete = processed >= i.totalRows;
        await tx.update(commerceImports).set({ processedRows: processed, appliedRows: i.appliedRows + applied, status: complete ? "completed" : "processing", updatedAt: new Date() }).where(eq(commerceImports.id, id));
        if (complete) await writeAudit(tx, { shopId: i.shopId, actorUserId: i.approvedBy ?? i.createdBy, action: "commerce.import_changed", entityType: "commerce_import", entityId: id, metadata: { status: "completed", applied: i.appliedRows + applied, total: i.totalRows } });
        return complete;
      });
      chunks += 1;
      if (done) break;
    }
  }
  return { chunks };
}

async function applyRow(tx: Tx, i: typeof commerceImports.$inferSelect, r: Record<string, unknown>): Promise<boolean> {
  if (i.kind === "products") {
    const [p] = await tx
      .insert(products)
      .values({ merchantId: i.merchantId, sku: String(r.sku), name: String(r.name), nameSearch: foldName(String(r.name)), barcode: (r.barcode as string | null) ?? null, unit: r.unit as never, costMinor: (r.costMinor as number | null) ?? null, taxRateBp: Number(r.taxRateBp ?? 0), createdBy: i.approvedBy ?? i.createdBy })
      .onConflictDoNothing()
      .returning({ id: products.id });
    if (!p) return false; // created since the preview (or barcode taken): skipped, never overwritten
    await tx.insert(productPrices).values({ merchantId: i.merchantId, productId: p.id, kind: "regular", priceMinor: Number(r.priceMinor), reason: `import ${i.id}`, createdBy: i.approvedBy ?? i.createdBy });
    return true;
  }
  if (i.kind === "suppliers") {
    const [s] = await tx
      .insert(suppliers)
      .values({ merchantId: i.merchantId, name: String(r.name), nameSearch: foldName(String(r.name)), reference: (r.reference as string | null) ?? null, contactName: (r.contactName as string | null) ?? null, phone: (r.phone as string | null) ?? null, email: (r.email as string | null) ?? null, leadTimeDays: (r.leadTimeDays as number | null) ?? null, createdBy: i.approvedBy ?? i.createdBy })
      .onConflictDoNothing()
      .returning({ id: suppliers.id });
    return Boolean(s);
  }
  const loc = (await tx.execute(sql`select id from stock_locations where shop_id = ${i.shopId} and kind = 'shop' limit 1`)) as unknown as { rows: { id: string }[] };
  const locationId = loc.rows[0]?.id;
  if (!locationId) return false;
  const res = await applyMovement(tx, { merchantId: i.merchantId, locationId, productId: String(r.productId), type: "OPENING_BALANCE", qtyMilli: Number(r.qtyMilli), unitCostMinor: (r.unitCostMinor as number | null) ?? null, sourceType: "import", sourceId: i.id, operationId: `import:${i.id}:${String(r.row)}`, actorUserId: i.approvedBy ?? i.createdBy, reason: "opening stock import", guardNegative: false });
  return !res.replayed;
}
