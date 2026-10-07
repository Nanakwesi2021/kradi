import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import type { MerchantContext } from "@/server/auth/context";
import { setFeature } from "@/server/commerce/config";
import { createProduct } from "@/server/commerce/catalog";
import { adjustStock } from "@/server/commerce/inventory";
import { merchantWithShop, op } from "../helpers";
import { flag } from "../phase12/world";

/** Commerce on: platform flags, and the owner activates the features (the implicit plan includes pos, inventory, crm, cash). */
export async function commerceShop(db: Db, opts: { enterprise?: boolean; features?: ("pos" | "inventory" | "crm" | "cash" | "procurement" | "orders" | "automation")[]; name?: string; limit?: number | null } = {}) {
  await flag(db, "commerce_os", true);
  if (opts.enterprise) {
    await flag(db, "commerce_enterprise", true);
    await db.execute(sql.raw(`insert into platform_settings (key, value, updated_by) select 'commerce_implicit_plan_features', '"pos,inventory,crm,cash,procurement,orders,automation"'::jsonb, id from users limit 1 on conflict (key) do update set value = excluded.value`));
  }
  const m = await merchantWithShop(db, opts.name ?? "Hanout Commerce", opts.limit === undefined ? 50_000 : opts.limit);
  for (const f of opts.features ?? ["pos", "inventory", "cash", "crm"]) await setFeature(db, m.ctx, f, "active");
  return m;
}

export async function product(db: Db, ctx: MerchantContext, p: { name: string; priceMinor: number; sku?: string; barcode?: string; unit?: "piece" | "kg"; stockMilli?: number; costMinor?: number; taxRateBp?: number; lowStockMilli?: number }) {
  const created = await createProduct(db, ctx, { name: p.name, sku: p.sku, barcode: p.barcode, unit: p.unit ?? "piece", priceMinor: p.priceMinor, costMinor: p.costMinor ?? null, taxRateBp: p.taxRateBp, lowStockMilli: p.lowStockMilli ?? null });
  if (p.stockMilli) await adjustStock(db, ctx, { productId: created.id, type: "OPENING_BALANCE", qtyMilli: p.stockMilli, reason: "opening count", operationId: op() });
  return created;
}
