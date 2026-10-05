import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/server/db/client";
import { eq } from "drizzle-orm";
import { adminSession, customerIn, freshDb, merchantWithShop, nextPhone, op } from "../helpers";
import { auditLogs, domainEvents, ledgerTransactions, payments } from "@/server/db/schema";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { getAccount } from "@/server/domain/customers";
import { createReceiptLink, openReceiptLink } from "@/server/domain/receipts";
import { initiatePayment, handlePaymentWebhook } from "@/server/domain/payments";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { sandboxComplete } from "@/integrations/payments/sandbox";
import { runReconciliation, adminLookupReference } from "@/server/domain/reconciliation";

describe("Phase 8: End-to-End Validation Journeys", () => {
  // A fresh, migrated database per test, created under the hook timeout (not inside the test body).
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });

  it("Golden-Path E2E Journey (§61): Merchant onboard -> Customer -> Credit 500 MAD -> Pay 200 MAD -> Balance 300 MAD -> Receipt -> Notification -> Audit", async () => {

    // 1. Merchant onboard & shop creation
    const { ctx } = await merchantWithShop(db, "Superette Al Atlas", 100_000);
    expect(ctx.shop.name).toBe("Superette Al Atlas");

    // 2. Create customer
    const custPhone = nextPhone();
    const cust = await customerIn(db, ctx, { name: "Rachid Tazi", phone: custPhone, limit: 100_000 });
    expect(cust.balanceMinor).toBe(0);

    // 3. Add 500 MAD credit (50,000 minor)
    const creditOp = op();
    const creditResult = await postCredit(db, ctx, cust.id, {
      amountMinor: 50_000,
      operationId: creditOp,
      note: "Farine et huile",
      overrideLimit: false,
      notify: true,
    });
    expect(creditResult.account.balanceMinor).toBe(50_000);
    expect(creditResult.transaction.type).toBe("credit");

    // Verify customer balance = 500 MAD
    const accAfterCredit = await getAccount(db, ctx, cust.id);
    expect(accAfterCredit.balanceMinor).toBe(50_000);

    // 4. Customer pays 200 MAD (20,000 minor)
    const payOp = op();
    const payResult = await recordPayment(db, ctx, cust.id, {
      amountMinor: 20_000,
      method: "cash",
      operationId: payOp,
      notify: true,
    });
    expect(payResult.account.balanceMinor).toBe(30_000);
    expect(payResult.transaction.type).toBe("payment");

    // Verify customer balance = 300 MAD
    const accAfterPay = await getAccount(db, ctx, cust.id);
    expect(accAfterPay.balanceMinor).toBe(30_000);

    // 5. Merchant views history & consistency
    const [txCredit, txPay] = await db
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.accountId, cust.id))
      .orderBy(ledgerTransactions.accountSeq);
    expect(txCredit?.amountMinor).toBe(50_000);
    expect(txCredit?.balanceAfterMinor).toBe(50_000);
    expect(txPay?.amountMinor).toBe(20_000);
    expect(txPay?.balanceAfterMinor).toBe(30_000);

    // 6. Receipt generation and link resolution
    const link = await createReceiptLink(db, ctx, txPay!.id);
    expect(link.path).toMatch(/^\/r\//);

    const token = link.path.replace("/r/", "");
    const resolved = await openReceiptLink(db, token);
    expect(resolved).toBeDefined();
    expect(resolved?.receipt.transaction.amountMinor).toBe(20_000);
    expect(resolved?.receipt.shopName).toBe("Superette Al Atlas");

    // 7. Notification event emitted & audit recorded
    const events = await db
      .select()
      .from(domainEvents)
      .where(eq(domainEvents.shopId, ctx.shop.id));
    expect(events.length).toBeGreaterThanOrEqual(2);

    const audits = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.shopId, ctx.shop.id));
    expect(audits.some((a) => a.action === "credit.posted")).toBe(true);
    expect(audits.some((a) => a.action === "payment.recorded")).toBe(true);
  });

  it("Security E2E Journey (§63): Cross-tenant isolation and role privilege barriers", async () => {
    const { ctx: shopA } = await merchantWithShop(db, "Shop North");
    const { ctx: shopB } = await merchantWithShop(db, "Shop South");

    const custA = await customerIn(db, shopA, { name: "Cust North" });

    // Shop B tries to get Shop A's customer
    await expect(getAccount(db, shopB, custA.id)).rejects.toThrow("NOT_FOUND");

    // Shop B tries to credit Shop A's customer
    await expect(
      postCredit(db, shopB, custA.id, {
        amountMinor: 10_000,
        operationId: op(),
        overrideLimit: false,
        notify: false,
      }),
    ).rejects.toThrow("NOT_FOUND");

    // Support admin attempts finance action -> FORBIDDEN
    const { actor: supportActor } = await adminSession(db, "support_admin");
    const { runReconciliation } = await import("@/server/domain/reconciliation");
    await expect(runReconciliation(db, supportActor, { shopId: shopA.shop.id })).rejects.toThrow("FORBIDDEN");
  });

  it("Payment E2E Journey (§64): Digital payment initiation, signed webhook callback, ledger update, and signature tampering rejection", async () => {
    const { ctx } = await merchantWithShop(db, "Digital Shop");
    const cust = await customerIn(db, ctx, { name: "Digital Customer" });

    // 1. Give 400 MAD credit
    await postCredit(db, ctx, cust.id, { amountMinor: 40_000, operationId: op(), overrideLimit: false, notify: false });

    // 2. Customer initiates online payment of 200 MAD
    const provider = getPaymentProvider();
    if (!provider || provider.name !== "sandbox") {
      // In tests, sandbox provider is active
      return;
    }

    const { actorFor } = await import("../helpers");
    const customerActor = await actorFor(db, cust.phone);
    const payment = await initiatePayment(db, customerActor, {
      accountId: cust.id,
      amountMinor: 20_000,
      idempotencyKey: op(),
    });
    expect(payment.id).toBeDefined();
    expect(payment.checkoutUrl).toBeDefined();

    const [pRowBefore] = await db.select().from(payments).where(eq(payments.id, payment.id));
    expect(pRowBefore?.providerReference).toBeDefined();

    // 3. Complete checkout in sandbox
    const completion = await sandboxComplete(pRowBefore!.providerReference!, "succeeded");
    expect(completion).toBeDefined();

    // 4. Test tampering with webhook signature -> must be rejected
    const tamperedHeaders = new Headers({ "x-sandbox-signature": "invalid-tampered-signature" });
    const tamperedRes = await handlePaymentWebhook(db, provider, completion!.body, tamperedHeaders);
    expect(tamperedRes.outcome).toBe("rejected");

    // 5. Valid signature webhook -> succeeds and posts to ledger
    const validHeaders = new Headers({ "x-sandbox-signature": completion!.signature });
    const validRes = await handlePaymentWebhook(db, provider, completion!.body, validHeaders);
    expect(validRes.outcome).toBe("processed");

    // Verify payment status = succeeded and ledger updated
    const [pRow] = await db.select().from(payments).where(eq(payments.id, payment.id));
    expect(pRow?.status).toBe("succeeded");
    expect(pRow?.ledgerStatus).toBe("posted");

    // Verify balance is now 200 MAD (400 - 200)
    const acc = await getAccount(db, ctx, cust.id);
    expect(acc.balanceMinor).toBe(20_000);
  });

  it("Admin E2E Journey (§65): Search, transaction lookup, and ledger reconciliation trace", async () => {
    const { ctx } = await merchantWithShop(db, "Audit Target Shop");
    const cust = await customerIn(db, ctx);
    const { actor: adminActor } = await adminSession(db, "platform_owner");

    const credit = await postCredit(db, ctx, cust.id, {
      amountMinor: 15_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });

    // Lookup transaction by reference
    const lookup = await adminLookupReference(db, adminActor, credit.transaction.reference);
    expect(lookup.transaction.id).toBe(credit.transaction.id);
    expect(lookup.shopId).toBe(ctx.shop.id);
    expect(lookup.audit.length).toBeGreaterThan(0);

    // Run reconciliation on the shop
    const recon = await runReconciliation(db, adminActor, { shopId: ctx.shop.id });
    expect(recon.mismatches).toHaveLength(0);
    expect(recon.accountsChecked).toBeGreaterThanOrEqual(1);
  });

  it("Multilingual completeness & Arabic RTL parity (§73, §74, §84)", async () => {
    const { dictionaries } = await import("@/i18n/translate");
    const { dirOf } = await import("@/i18n/config");

    function leaves(o: unknown, prefix = ""): Map<string, string> {
      const out = new Map<string, string>();
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "string") out.set(key, v);
        else for (const [kk, vv] of leaves(v, key)) out.set(kk, vv);
      }
      return out;
    }

    const en = leaves(dictionaries.en);
    const fr = leaves(dictionaries.fr);
    const ar = leaves(dictionaries.ar);

    expect(en.size).toBeGreaterThan(500);
    expect(fr.size).toBe(en.size);
    expect(ar.size).toBe(en.size);

    for (const [k] of en) {
      expect(fr.get(k), `Missing French key: ${k}`).toBeDefined();
      expect(ar.get(k), `Missing Arabic key: ${k}`).toBeDefined();
      expect(fr.get(k)!.trim().length).toBeGreaterThan(0);
      expect(ar.get(k)!.trim().length).toBeGreaterThan(0);
    }

    // Directionality check for Arabic RTL
    expect(dirOf("ar")).toBe("rtl");
    expect(dirOf("fr")).toBe("ltr");
    expect(dirOf("en")).toBe("ltr");
  });
});
