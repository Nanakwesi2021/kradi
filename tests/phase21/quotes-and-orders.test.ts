import { describe, it, expect, beforeEach } from "vitest";
import { freshDb, merchantWithShop } from "../helpers";
import { testAdminActor, createVerifiedProvider, createSampleListing } from "./world";
import { requestQuote, provideQuote, acceptQuote, getQuoteDetail } from "@/server/marketplace/quotes";
import {
  createOrderFromQuote,
  createDirectOrder,
  transitionOrderStatus,
  getOrderDetail,
} from "@/server/marketplace/orders";
import type { Db } from "@/server/db/client";

describe("Phase 21: Marketplace Quotes & Orders Workflow", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it("completes full RFQ -> Quote -> Accept -> Order flow", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Grossiste Sucre & Thé");
    const provider = await createVerifiedProvider(db, providerCtx, admin);

    const { ctx: buyerCtx } = await merchantWithShop(db, "Épicerie Al Baraka");

    // 1. Merchant requests quote
    const rfq = await requestQuote(db, buyerCtx, {
      providerId: provider.id,
      shopId: buyerCtx.shop.id,
      requestNotes: "Besoin de 50 cartons de thé vert Sultan pour réassort.",
      lines: [
        {
          description: "Thé Vert Sultan 200g (Carton de 24)",
          qtyMilli: 50000, // 50 cartons
          unit: "carton",
        },
      ],
    });

    expect(rfq.status).toBe("requested");
    expect(rfq.version).toBe(1);
    expect(rfq.lines.length).toBe(1);

    // 2. Provider provides pricing quote
    const lineId = rfq.lines[0]!.id;
    const quoted = await provideQuote(db, {
      quoteId: rfq.id,
      providerMerchantId: providerCtx.shop.merchantId,
      validUntil: new Date(Date.now() + 7 * 86400000), // 7 days
      shippingMinor: 15000, // 150.00 MAD
      taxMinor: 0,
      providerNotes: "Prix remisé grossiste, livraison incluse.",
      lines: [
        {
          id: lineId,
          unitPriceMinor: 28000, // 280.00 MAD per carton
        },
      ],
    });

    expect(quoted).toBeDefined();
    expect(quoted!.status).toBe("quoted");
    // subtotal = 50 * 280.00 = 14,000.00 MAD (1,400,000 minor)
    expect(quoted!.subtotalMinor).toBe(1400000);
    expect(quoted!.shippingMinor).toBe(15000);
    expect(quoted!.totalMinor).toBe(1415000);

    // 3. Buyer accepts quote
    const accepted = await acceptQuote(db, buyerCtx, quoted!.id);
    expect(accepted).toBeDefined();
    expect(accepted!.status).toBe("accepted");
    expect(accepted!.acceptedAt).not.toBeNull();

    // 4. Buyer creates order from accepted quote
    const order = await createOrderFromQuote(db, buyerCtx, {
      quoteId: accepted!.id,
      clientOperationId: "op-rfq-order-001",
      deliveryNotes: "Livrer le matin avant 11h.",
      shippingAddress: {
        address: "12 Rue des Almohades",
        city: "Casablanca",
        phone: "+212661234567",
      },
    });

    expect(order.status).toBe("submitted");
    expect(order.totalMinor).toBe(1415000);
    expect(order.clientOperationId).toBe("op-rfq-order-001");

    // 5. Provider confirms and completes order
    const confirmed = await transitionOrderStatus(
      db,
      order.id,
      providerCtx.shop.merchantId,
      "confirmed"
    );
    expect(confirmed).toBeDefined();
    expect(confirmed!.status).toBe("confirmed");

    const processing = await transitionOrderStatus(
      db,
      order.id,
      providerCtx.shop.merchantId,
      "processing"
    );
    expect(processing).toBeDefined();
    expect(processing!.status).toBe("processing");

    const fulfilling = await transitionOrderStatus(
      db,
      order.id,
      providerCtx.shop.merchantId,
      "fulfilling"
    );
    expect(fulfilling).toBeDefined();
    expect(fulfilling!.status).toBe("fulfilling");

    const completed = await transitionOrderStatus(
      db,
      order.id,
      providerCtx.shop.merchantId,
      "completed"
    );
    expect(completed).toBeDefined();
    expect(completed!.status).toBe("completed");
    expect(completed!.completedAt).not.toBeNull();
  });

  it("supports direct ordering with idempotency deduplication", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Grossiste Boissons");
    const provider = await createVerifiedProvider(db, providerCtx, admin);
    const listing = await createSampleListing(db, providerCtx, provider.id);

    const { ctx: buyerCtx } = await merchantWithShop(db, "Café Maârif");

    const input = {
      providerId: provider.id,
      listingId: listing.id,
      shopId: buyerCtx.shop.id,
      qtyMilli: 2000, // 2 cartons
      clientOperationId: "op-direct-ord-unique-123",
      shippingAddress: {
        address: "Boulevard Zerktouni",
        city: "Casablanca",
      },
    };

    // First attempt creates order
    const order1 = await createDirectOrder(db, buyerCtx, input);
    expect(order1).toBeDefined();
    expect(order1.status).toBe("submitted");
    expect(order1.subtotalMinor).toBe(84000); // 420.00 x 2 = 840.00 MAD

    // Second identical attempt with same clientOperationId returns the same order (idempotent)
    const order2 = await createDirectOrder(db, buyerCtx, input);
    expect(order2.id).toBe(order1.id);
  });
});
