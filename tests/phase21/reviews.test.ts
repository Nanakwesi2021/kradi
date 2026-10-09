import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb, merchantWithShop } from "../helpers";
import { testAdminActor, createVerifiedProvider, createSampleListing } from "./world";
import { createDirectOrder, transitionOrderStatus } from "@/server/marketplace/orders";
import { submitReview, replyToReview, listReviewsForProvider } from "@/server/marketplace/reviews";
import { marketplaceProviders } from "@/server/db/schema";
import type { Db } from "@/server/db/client";

describe("Phase 21: Marketplace Reviews & Anti-Manipulation", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it("permits review only on COMPLETED order and updates provider rating statistics", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Fournisseur Agro");
    const provider = await createVerifiedProvider(db, providerCtx, admin);
    const listing = await createSampleListing(db, providerCtx, provider.id);

    const { ctx: buyerCtx } = await merchantWithShop(db, "Épicerie Tanger");
    const order = await createDirectOrder(db, buyerCtx, {
      providerId: provider.id,
      listingId: listing.id,
      shopId: buyerCtx.shop.id,
      qtyMilli: 2000,
      clientOperationId: "op-review-test-1",
    });

    // 1. Review fails when order is only submitted
    await expect(
      submitReview(db, buyerCtx, {
        orderId: order.id,
        rating: 5,
        body: "Tentative d'avis prématuré",
      })
    ).rejects.toThrow();

    // 2. Transition order through to completed
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "confirmed");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "processing");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "fulfilling");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "completed");

    // 3. Review succeeds now
    const review = await submitReview(db, buyerCtx, {
      orderId: order.id,
      rating: 5,
      title: "Excellent service et livraison rapide",
      body: "Marchandise reçue en parfait état en moins de 24 heures.",
    });

    expect(review.id).toBeDefined();
    expect(review.rating).toBe(5);

    // 4. Provider stats updated
    const [pUpdated] = await db
      .select()
      .from(marketplaceProviders)
      .where(eq(marketplaceProviders.id, provider.id));

    expect(pUpdated).toBeDefined();
    expect(pUpdated!.ratingCount).toBe(1);
    expect(pUpdated!.ratingAvg).toBe(500); // 5.00 stars = 500

    // 5. Duplicate review on the same order fails (anti-manipulation)
    await expect(
      submitReview(db, buyerCtx, {
        orderId: order.id,
        rating: 4,
        body: "Tentative de deuxième avis",
      })
    ).rejects.toThrow();
  });

  it("allows provider to submit official reply to review", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Fournisseur Emballage");
    const provider = await createVerifiedProvider(db, providerCtx, admin);
    const listing = await createSampleListing(db, providerCtx, provider.id);

    const { ctx: buyerCtx } = await merchantWithShop(db, "Boulangerie Casablanca");
    const order = await createDirectOrder(db, buyerCtx, {
      providerId: provider.id,
      listingId: listing.id,
      shopId: buyerCtx.shop.id,
      qtyMilli: 1000,
      clientOperationId: "op-review-reply-2",
    });

    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "confirmed");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "processing");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "fulfilling");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "completed");

    const review = await submitReview(db, buyerCtx, {
      orderId: order.id,
      rating: 4,
      body: "Bonne qualité d'emballage mais retard de 2 heures.",
    });

    const replied = await replyToReview(
      db,
      providerCtx,
      review.id,
      "Merci pour votre retour. Nous avons optimisé notre tournée de livraison."
    );

    expect(replied.providerReply).toContain("Merci pour votre retour");
    expect(replied.repliedAt).not.toBeNull();

    const reviews = await listReviewsForProvider(db, provider.id);
    expect(reviews.length).toBe(1);
    expect(reviews[0]!.providerReply).toBeDefined();
  });
});
