import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb, merchantWithShop } from "../helpers";
import { testAdminActor, createVerifiedProvider, createSampleListing } from "./world";
import { createDirectOrder, transitionOrderStatus } from "@/server/marketplace/orders";
import { openDispute, addDisputeEvent, resolveDispute } from "@/server/marketplace/disputes";
import { marketplaceOrders, marketplaceDisputeEvents } from "@/server/db/schema";
import type { Db } from "@/server/db/client";

describe("Phase 21: Marketplace Dispute Resolution Workflow", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it("opens dispute on order, records timeline, and allows admin arbitration", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Fournisseur Laitier");
    const provider = await createVerifiedProvider(db, providerCtx, admin);
    const listing = await createSampleListing(db, providerCtx, provider.id, { priceMinor: 30000 });

    const { ctx: buyerCtx } = await merchantWithShop(db, "Superette Agdal");
    const order = await createDirectOrder(db, buyerCtx, {
      providerId: provider.id,
      listingId: listing.id,
      shopId: buyerCtx.shop.id,
      qtyMilli: 5000, // 5 units = 150,000 minor
      clientOperationId: "op-dispute-test-1",
    });

    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "confirmed");

    // 1. Buyer opens dispute
    const dispute = await openDispute(db, buyerCtx, {
      orderId: order.id,
      reason: "damaged_goods",
      claimAmountMinor: 60000, // 2 damaged units = 600.00 MAD
      body: "Deux cartons sont arrivés détrempés avec bouteilles cassées.",
    });

    expect(dispute.id).toBeDefined();
    expect(dispute.status).toBe("open");
    expect(dispute.reference).toContain("MP-DSP");

    // Order status should now reflect disputed
    const [ord] = await db.select().from(marketplaceOrders).where(eq(marketplaceOrders.id, order.id));
    expect(ord).toBeDefined();
    expect(ord!.status).toBe("disputed");

    // 2. Add provider explanation event
    await addDisputeEvent(
      db,
      dispute.id,
      providerCtx.userId,
      "provider_explanation",
      "Le transporteur a signalé un incident de freinage brusque. Nous proposons un remboursement partiel."
    );

    const events = await db
      .select()
      .from(marketplaceDisputeEvents)
      .where(eq(marketplaceDisputeEvents.disputeId, dispute.id));
    expect(events.length).toBe(2);

    // 3. Admin resolves dispute with resolution action
    const resolved = await resolveDispute(db, admin, {
      disputeId: dispute.id,
      status: "resolved",
      resolutionAction: "refund_partial",
      resolution: "Remboursement partiel validé de 600.00 MAD pour les 2 cartons endommagés.",
      resolvedAmountMinor: 60000,
    });

    expect(resolved.status).toBe("resolved");
    expect(resolved.resolutionAction).toBe("refund_partial");
    expect(resolved.resolvedAmountMinor).toBe(60000);
    expect(resolved.resolvedAt).not.toBeNull();
  });
});
