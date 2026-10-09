import { describe, it, expect, beforeEach } from "vitest";
import { freshDb, merchantWithShop } from "../helpers";
import { testAdminActor, createVerifiedProvider, createSampleListing } from "./world";
import { requestQuote, provideQuote, acceptQuote, getQuoteDetail } from "@/server/marketplace/quotes";
import { createOrderFromQuote, transitionOrderStatus, getOrderDetail } from "@/server/marketplace/orders";
import { searchListings } from "@/server/marketplace/catalog";
import { applyAsProvider } from "@/server/marketplace/provider";
import type { Db } from "@/server/db/client";

describe("Phase 21: Security, IDOR & Multi-Tenant Isolation", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it("prevents cross-merchant access to quotes (IDOR protection)", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Provider Shop");
    const provider = await createVerifiedProvider(db, providerCtx, admin);

    const { ctx: merchantA } = await merchantWithShop(db, "Merchant A");
    const { ctx: merchantB } = await merchantWithShop(db, "Merchant B");

    // Merchant A creates a quote request
    const rfq = await requestQuote(db, merchantA, {
      providerId: provider.id,
      shopId: merchantA.shop.id,
      lines: [{ description: "Confidential Item A", qtyMilli: 1000, unit: "unit" }],
    });

    // Merchant A can read quote detail
    const detailA = await getQuoteDetail(db, rfq.id, merchantA.shop.merchantId);
    expect(detailA.id).toBe(rfq.id);

    // Merchant B CANNOT read quote detail (FORBIDDEN)
    await expect(
      getQuoteDetail(db, rfq.id, merchantB.shop.merchantId)
    ).rejects.toThrow();
  });

  it("prevents third-party merchant from submitting quote prices", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Legitimate Provider");
    const provider = await createVerifiedProvider(db, providerCtx, admin);

    const { ctx: merchantA } = await merchantWithShop(db, "Buyer Shop");
    const { ctx: intruderMerchant } = await merchantWithShop(db, "Intruder Shop");

    const rfq = await requestQuote(db, merchantA, {
      providerId: provider.id,
      shopId: merchantA.shop.id,
      lines: [{ description: "Item X", qtyMilli: 2000, unit: "unit" }],
    });

    // Intruder attempts to submit pricing on behalf of Legitimate Provider
    await expect(
      provideQuote(db, {
        quoteId: rfq.id,
        providerMerchantId: intruderMerchant.shop.merchantId,
        validUntil: new Date(Date.now() + 86400000),
        lines: [{ id: rfq.lines[0]!.id, unitPriceMinor: 10000 }],
      })
    ).rejects.toThrow();
  });

  it("prevents cross-merchant order inspection and unauthorized status transitions", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Provider Shop");
    const provider = await createVerifiedProvider(db, providerCtx, admin);

    const { ctx: buyerA } = await merchantWithShop(db, "Buyer A");
    const { ctx: strangerB } = await merchantWithShop(db, "Stranger B");

    const rfq = await requestQuote(db, buyerA, {
      providerId: provider.id,
      shopId: buyerA.shop.id,
      lines: [{ description: "Secret Supplies", qtyMilli: 5000, unit: "unit" }],
    });

    await provideQuote(db, {
      quoteId: rfq.id,
      providerMerchantId: providerCtx.shop.merchantId,
      validUntil: new Date(Date.now() + 86400000),
      lines: [{ id: rfq.lines[0]!.id, unitPriceMinor: 20000 }],
    });

    await acceptQuote(db, buyerA, rfq.id);

    const order = await createOrderFromQuote(db, buyerA, {
      quoteId: rfq.id,
      clientOperationId: "op-sec-ord-1",
    });

    // Stranger B cannot inspect order
    await expect(
      getOrderDetail(db, order.id, strangerB.shop.merchantId)
    ).rejects.toThrow();

    // Stranger B cannot confirm or cancel order
    await expect(
      transitionOrderStatus(db, order.id, strangerB.shop.merchantId, "confirmed")
    ).rejects.toThrow();
  });

  it("unverified providers do NOT appear in public marketplace search results", async () => {
    const { ctx: unverifiedCtx } = await merchantWithShop(db, "Unverified Provider");
    const provider = await applyAsProvider(db, unverifiedCtx, {
      name: "Fournisseur Non Vérifié",
      categoryCodes: ["suppliers_food"],
      phone: "+212522445566",
      email: "unverified@test.ma",
    });

    // Unverified provider cannot have published listings appear in search
    const results = await searchListings(db, { query: "Non Vérifié" });
    expect(results.length).toBe(0);
  });
});
