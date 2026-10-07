import { z } from "zod";
import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { createProduct, searchProducts } from "@/server/commerce/catalog";

export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const q = query(req);
  return searchProducts(db, merchant, { text: q.q, categoryId: q.categoryId, includeArchived: q.archived === "1", limit: q.limit ? Number(q.limit) : undefined, after: q.after });
});

export const POST = route({ auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(120), sku: z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/).optional(), barcode: z.string().trim().regex(/^[0-9A-Za-z-]{4,32}$/).nullable().optional(), description: z.string().trim().max(500).nullable().optional(), categoryId: z.string().uuid().nullable().optional(), unit: z.enum(["piece", "pack", "box", "kg", "g", "l", "ml", "m"]).optional(), taxRateBp: z.number().int().min(0).max(10_000).optional(), costMinor: z.number().int().nonnegative().max(100_000_000).nullable().optional(), trackStock: z.boolean().optional(), lowStockMilli: z.number().int().nonnegative().max(1_000_000_000).nullable().optional(), overstockMilli: z.number().int().positive().max(1_000_000_000).nullable().optional(), variantOf: z.string().uuid().nullable().optional(), variantLabel: z.string().trim().max(40).nullable().optional(), imageUrl: z.string().url().startsWith("https://").max(500).nullable().optional(), priceMinor: z.number().int().positive().max(100_000_000).optional() }).strict() }, ({ db, merchant, body }) => createProduct(db, merchant, body));
