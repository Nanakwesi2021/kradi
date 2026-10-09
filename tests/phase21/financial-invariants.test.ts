import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { count } from "drizzle-orm";
import { freshDb, merchantWithShop } from "../helpers";
import { testAdminActor, createVerifiedProvider } from "./world";
import { requestQuote, provideQuote, acceptQuote } from "@/server/marketplace/quotes";
import { createOrderFromQuote, transitionOrderStatus } from "@/server/marketplace/orders";
import { submitReview } from "@/server/marketplace/reviews";
import { ledgerTransactions } from "@/server/db/schema";
import type { Db } from "@/server/db/client";

describe("Phase 21: Critical Financial Boundary Invariants", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it("STATIC SCAN: verifies zero occurrences of direct ledger writes in src/server/marketplace/", () => {
    const marketplaceDir = join(process.cwd(), "src/server/marketplace");
    const files = readdirSync(marketplaceDir).filter((f) => f.endsWith(".ts"));

    expect(files.length).toBeGreaterThanOrEqual(7);

    for (const file of files) {
      const content = readFileSync(join(marketplaceDir, file), "utf-8");

      // Verify no direct imports or mutations of ledgerTransactions or customerAccounts balance
      expect(content).not.toContain("ledgerTransactions");
      expect(content).not.toContain("ledger_transactions");
      expect(content).not.toContain("insert(ledgerTransactions)");
      expect(content).not.toContain("customer_accounts");
      expect(content).not.toContain("balanceMinor");
    }
  });

  it("DYNAMIC INVARIANT: full marketplace lifecycle executes without mutating ledger_transactions or customer accounts", async () => {
    // 1. Snapshot initial ledger transactions count
    const [initialLedger] = await db.select({ count: count() }).from(ledgerTransactions);
    const initialLedgerCount = initialLedger?.count ?? 0;

    // 2. Perform entire marketplace operations
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Fournisseur Grossiste");
    const provider = await createVerifiedProvider(db, providerCtx, admin);

    const { ctx: buyerCtx } = await merchantWithShop(db, "Épicerie Acheteuse");

    // RFQ
    const rfq = await requestQuote(db, buyerCtx, {
      providerId: provider.id,
      shopId: buyerCtx.shop.id,
      lines: [{ description: "Produit A", qtyMilli: 10000, unit: "carton" }],
    });

    const quoted = await provideQuote(db, {
      quoteId: rfq.id,
      providerMerchantId: providerCtx.shop.merchantId,
      validUntil: new Date(Date.now() + 86400000),
      lines: [{ id: rfq.lines[0]!.id, unitPriceMinor: 50000 }],
    });

    const accepted = await acceptQuote(db, buyerCtx, quoted!.id);

    const order = await createOrderFromQuote(db, buyerCtx, {
      quoteId: accepted!.id,
      clientOperationId: "op-fin-inv-001",
    });

    // Lifecycle transitions
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "confirmed");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "processing");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "fulfilling");
    await transitionOrderStatus(db, order.id, providerCtx.shop.merchantId, "completed");

    // Review
    await submitReview(db, buyerCtx, {
      orderId: order.id,
      rating: 5,
      body: "Transaction marketplace terminée sans impact direct sur le grand livre.",
    });

    // 3. Snapshot ledger transactions count again
    const [finalLedger] = await db.select({ count: count() }).from(ledgerTransactions);
    const finalLedgerCount = finalLedger?.count ?? 0;

    // INVARIANT VERIFICATION: Exactly equal, zero ledger writes
    expect(finalLedgerCount).toBe(initialLedgerCount);
  });
});
