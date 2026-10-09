import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb, merchantWithShop } from "../helpers";
import { testAdminActor, createVerifiedProvider, createSampleListing } from "./world";
import { createDirectOrder, transitionOrderStatus } from "@/server/marketplace/orders";
import { calculateAndRecordCommission } from "@/server/marketplace/commission";
import { marketplaceCommissions } from "@/server/db/schema";
import type { Db } from "@/server/db/client";

describe("Phase 21: Marketplace Commission Calculation & Settlement Readiness", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it("calculates reproducible, versioned commission upon order completion", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Distributeur Produits Laitiers");
    const provider = await createVerifiedProvider(db, providerCtx, admin); // default 200 bp (2.0%)
    const listing = await createSampleListing(db, providerCtx, provider.id, {
      priceMinor: 50000, // 500.00 MAD
    });

    const { ctx: buyerCtx } = await merchantWithShop(db, "Épicerie Rabat");

    const order = await createDirectOrder(db, buyerCtx, {
      providerId: provider.id,
      listingId: listing.id,
      shopId: buyerCtx.shop.id,
      qtyMilli: 10000, // 10 units = 5,000.00 MAD = 500,000 minor
      clientOperationId: "op-commission-test-1",
    });

    expect(order.totalMinor).toBe(500000);

    // Progress through lifecycle to completed
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "confirmed");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "processing");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "fulfilling");
    const completed = await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "completed");

    expect(completed).toBeDefined();
    expect(completed!.status).toBe("completed");

    // Commission should have been automatically calculated & recorded
    const [commission] = await db
      .select()
      .from(marketplaceCommissions)
      .where(eq(marketplaceCommissions.orderId, order.id));

    expect(commission).toBeDefined();
    expect(commission!.ruleVersion).toBe("v1");
    expect(commission!.rateBp).toBe(200);
    expect(commission!.orderAmountMinor).toBe(500000);
    // 2.0% of 500,000 minor = 10,000 minor (100.00 MAD)
    expect(commission!.commissionAmountMinor).toBe(10000);
    expect(commission!.status).toBe("pending");
  });

  it("is idempotent: repeated commission calls return identical historical calculation", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Distributeur Détergents");
    const provider = await createVerifiedProvider(db, providerCtx, admin);
    const listing = await createSampleListing(db, providerCtx, provider.id, { priceMinor: 25000 });

    const { ctx: buyerCtx } = await merchantWithShop(db, "Hanout Fès");
    const order = await createDirectOrder(db, buyerCtx, {
      providerId: provider.id,
      listingId: listing.id,
      shopId: buyerCtx.shop.id,
      qtyMilli: 4000, // 4 units = 100,000 minor
      clientOperationId: "op-comm-idempotent-2",
    });

    const c1 = await calculateAndRecordCommission(db, order.id);
    const c2 = await calculateAndRecordCommission(db, order.id);

    expect(c1).toBeDefined();
    expect(c2).toBeDefined();
    expect(c1!.id).toBe(c2!.id);
    expect(c1!.commissionAmountMinor).toBe(c2!.commissionAmountMinor);
  });
});
