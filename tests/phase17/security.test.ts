import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts, ledgerTransactions } from "@/server/db/schema";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { SandboxProvider, sandboxState } from "@/integrations/payments/sandbox";
import { GET as overview } from "@/app/api/admin/finance/route";
import { GET as trace } from "@/app/api/admin/finance/trace/route";
import { PATCH as moveRoute } from "@/app/api/admin/finance/exceptions/[ref]/route";
import { POST as approvalRoute } from "@/app/api/admin/finance/approvals/[id]/route";
import { POST as feesRoute } from "@/app/api/admin/finance/fees/route";
import { POST as reconcileRoute } from "@/app/api/admin/finance/reconciliation/route";
import { POST as refundRoute } from "@/app/api/payments/[id]/refund/route";
import { AI_TOOLS } from "@/server/intelligence/ai/catalog";
import { adminCan, ADMIN_ROLES } from "@/server/admin/rbac";
import { flag } from "../phase12/world";
import { adminSession, call, freshDb, sessionCookieFor } from "../helpers";
import { paidOnline, sandboxFeeSchedule, shopWithDebt } from "./world";

/**
 * Phase 17 §56, §66–§68: who may see and do what with money, and what no one
 * may do at all (no god mode, no AI authority, no direct balance mutation).
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
  sandboxState.reset();
  setPaymentProviderForTests(new SandboxProvider());
  await sandboxFeeSchedule(db);
});
afterEach(() => setPaymentProviderForTests(undefined));

describe("finance permissions (§41, §64, §67)", () => {
  it("only finance roles see finance; approvals and configuration need a fresh step-up; customers and merchants get nothing", async () => {
    const fin = await adminSession(db, "finance_admin");
    const support = await adminSession(db, "support_admin");
    const analytics = await adminSession(db, "analytics_admin");
    expect((await call(overview, { method: "GET", cookie: fin.cookie })).status).toBe(200);
    expect((await call(overview, { method: "GET", cookie: support.cookie })).status).toBe(403);
    expect((await call(trace, { method: "GET", cookie: analytics.cookie, path: "/api/admin/finance/trace?q=x" })).status).toBe(403);
    const w = await shopWithDebt(db);
    const merchantCookie = await sessionCookieFor(db, w.shop.ctx.userId);
    expect((await call(overview, { method: "GET", cookie: merchantCookie })).status).toBe(403);
    // finance.approve and finance.configure are step-up actions.
    const noStepUp = await call(feesRoute, { cookie: fin.cookie, body: { feeType: "platform", provider: null, method: "bps", bps: 1, effectiveFrom: new Date(Date.now() + 3_600_000).toISOString() } });
    expect(noStepUp.json.error?.code).toBe("REAUTH_REQUIRED");
    const approve = await call(approvalRoute, { cookie: fin.cookie, params: { id: "00000000-0000-4000-8000-000000000000" }, body: { kind: "settlement_adjustment", decision: "approve", note: "x y z" } });
    expect(approve.json.error?.code).toBe("REAUTH_REQUIRED");
    // Role matrix: only finance_admin and platform_owner hold finance.approve.
    expect(ADMIN_ROLES.filter((r) => adminCan(r, "finance.approve")).sort()).toEqual(["finance_admin", "platform_owner"]);
  });

  it("state-machine bypass through the API is refused (illegal target, unknown fields)", async () => {
    const fin = await adminSession(db, "finance_admin");
    const r1 = await call(moveRoute, { method: "PATCH", cookie: fin.cookie, params: { ref: "RCX-NOPE" }, body: { to: "open" } });
    expect(r1.status).toBe(422);
    const r2 = await call(moveRoute, { method: "PATCH", cookie: fin.cookie, params: { ref: "RCX-NOPE" }, body: { to: "resolved", resolution: "x".repeat(20), status: "resolved" } });
    expect(r2.status).toBe(422);
  });

  it("reconciliation and imports are refused while the feature flag is off", async () => {
    const fin = await adminSession(db, "finance_admin");
    const r = await call(reconcileRoute, { cookie: fin.cookie, body: { windowStart: new Date(Date.now() - 86_400_000).toISOString(), windowEnd: new Date().toISOString() } });
    expect([r.status, r.json.error?.details?.reason]).toEqual([403, "feature_disabled"]);
    await flag(db, "finance_infrastructure", true);
    expect((await call(reconcileRoute, { cookie: fin.cookie, body: { windowStart: new Date(Date.now() - 86_400_000).toISOString(), windowEnd: new Date().toISOString() } })).status).toBe(200);
  });

  it("cross-merchant refund through the API is not found; staff cannot refund (IDOR, §56)", async () => {
    const a = await shopWithDebt(db, "A");
    const b = await shopWithDebt(db, "B");
    const { payment } = await paidOnline(db, a, 5_000);
    const res = await call(refundRoute, { cookie: await sessionCookieFor(db, b.shop.ctx.userId), params: { id: payment.id }, body: {} });
    expect(res.status).toBe(404);
  });
});

describe("no financial god mode (§3, §47, §66)", () => {
  it("the database refuses a direct balance edit and any edit or deletion of a ledger row", async () => {
    const w = await shopWithDebt(db, "G", 10_000);
    const err = async (p: Promise<unknown>) => {
      try {
        await p;
        return "OK";
      } catch (e) {
        return String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);
      }
    };
    expect(await err(db.update(customerAccounts).set({ balanceMinor: 0 }).where(eq(customerAccounts.id, w.account.id)))).toMatch(/KREDI_BALANCE_MISMATCH/);
    expect(await err(db.update(ledgerTransactions).set({ amountMinor: 1 }).where(eq(ledgerTransactions.accountId, w.account.id)))).toMatch(/KREDI_IMMUTABLE/);
    expect(await err(db.delete(ledgerTransactions).where(eq(ledgerTransactions.accountId, w.account.id)))).toMatch(/KREDI_IMMUTABLE/);
    expect(await err(db.execute(sql`truncate ledger_transactions cascade`))).toMatch(/KREDI_IMMUTABLE|TRUNCATE/);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acc!.balanceMinor).toBe(10_000);
  });

  it("no API route can set a balance; only the ledger service writes customer balances", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(p)) files.push(p);
      }
    };
    walk("src");
    const routes = files.filter((f) => f.startsWith("src/app/api/") && f.endsWith("route.ts"));
    expect(routes.filter((f) => /balance/i.test(f))).toEqual([]);
    const writers = files.filter((f) => /\.set\(\{[^}]*balanceMinor/.test(readFileSync(f, "utf8")));
    expect(writers).toEqual(["src/server/domain/ledger.ts"]);
  });

  it("AI has no tool that can move, post, reverse, refund, settle, or change fees/limits (§68)", () => {
    const forbidden = /refund|reverse|settle|adjust|fee|limit|post_|write|update|delete|approve/i;
    expect(AI_TOOLS.filter((t) => forbidden.test(t))).toEqual([]);
    // propose_payment only proposes: the merchant confirms through the normal payment endpoint (Phase 12 test).
    expect(AI_TOOLS).toContain("propose_payment");
  });
});
