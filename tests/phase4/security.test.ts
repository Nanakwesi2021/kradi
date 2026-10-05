import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts, customers, productEvents } from "@/server/db/schema";
import { POST as customersPost } from "@/app/api/customers/route";
import { GET as similarGet } from "@/app/api/customers/similar/route";
import { PATCH as accountPatch } from "@/app/api/accounts/[id]/route";
import { GET as receiptRoute } from "@/app/api/transactions/[id]/receipt/route";
import { GET as prefsGet, PATCH as prefsPatch } from "@/app/api/me/preferences/route";
import { POST as eventsRoute } from "@/app/api/events/route";
import { GET as txListRoute } from "@/app/api/transactions/route";
import { GET as healthRoute } from "@/app/api/health/route";
import { postCredit } from "@/server/domain/ledger";
import { dispatchDomainEvents } from "@/server/domain/notifications";
import { sanitizeProps } from "@/server/domain/analytics";
import { actorFor, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

async function world() {
  const a = await merchantWithShop(db, "Hanout A");
  const b = await merchantWithShop(db, "Hanout B");
  const phoneA = nextPhone();
  const ca = await customerIn(db, a.ctx, { name: "Zineb Alami", phone: phoneA });
  const ta = await postCredit(db, a.ctx, ca.id, { amountMinor: 7_700, operationId: op(), overrideLimit: false, notify: true });
  const customerA = await actorFor(db, phoneA);
  return {
    a,
    b,
    ca,
    ta,
    phoneA,
    cookieA: await sessionCookieFor(db, a.ctx.userId),
    cookieB: await sessionCookieFor(db, b.ctx.userId),
    cookieCustomerA: await sessionCookieFor(db, customerA.userId),
  };
}

describe("customer enumeration and cross-tenant lookup (§49, §50)", () => {
  it("merchant B learns nothing about A's customer: create, similar-name check and search all stay in B", async () => {
    const w = await world();
    // Creating the same phone in B succeeds (no "already exists" oracle) and leaks no name or balance.
    const created = await call(customersPost, { cookie: w.cookieB, body: { name: "Zineb", phone: w.phoneA } });
    expect(created.status).toBe(200);
    expect(JSON.stringify(created.json)).not.toMatch(/Alami|7700|77,00/);
    // Similar-name check only looks at B's own carnet.
    const sim = await call(similarGet, { method: "GET", cookie: w.cookieB, path: "/api/customers/similar?name=Zineb%20Alami" });
    expect(JSON.stringify(sim.json)).not.toContain("Alami");
    // B's history never lists A's lines, whatever the filter.
    for (const qs of ["", "filter=credits", `account=${w.ca.id}`, "status=posted"]) {
      const r = await call(txListRoute, { method: "GET", cookie: w.cookieB, path: `/api/transactions?${qs}` });
      expect((r.json.data as { items: unknown[] }).items, qs).toHaveLength(0);
    }
  });

  it("IDOR: B cannot read A's receipt or edit A's customer; staff cannot edit either", async () => {
    const w = await world();
    expect((await call(receiptRoute, { method: "GET", cookie: w.cookieB, params: { id: w.ta.transaction.id } })).status).toBe(404);
    const patch = await call(accountPatch, { method: "PATCH", cookie: w.cookieB, params: { id: w.ca.id }, body: { status: "suspended" } });
    expect(patch.status).toBe(404);
    const staff = await staffOf(db, w.a.ctx);
    const staffPatch = await call(accountPatch, { method: "PATCH", cookie: await sessionCookieFor(db, staff.userId), params: { id: w.ca.id }, body: { status: "suspended" } });
    expect(staffPatch.status).toBe(403);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.ca.id));
    expect(acc!.status).toBe("active");
  });

  it("a customer reaches none of the merchant endpoints added in Phase 4", async () => {
    const w = await world();
    const c = w.cookieCustomerA;
    for (const r of [
      await call(receiptRoute, { method: "GET", cookie: c, params: { id: w.ta.transaction.id } }),
      await call(similarGet, { method: "GET", cookie: c, path: "/api/customers/similar?name=Zineb" }),
      await call(accountPatch, { method: "PATCH", cookie: c, params: { id: w.ca.id }, body: { notes: "x" } }),
      await call(txListRoute, { method: "GET", cookie: c }),
      await call(eventsRoute, { cookie: c, body: { name: "flow_completed" } }),
    ]) {
      expect(r.json.error?.code).toBe("SHOP_REQUIRED");
    }
  });

  it("preferences: a customer only ever changes their own row; anonymous is refused", async () => {
    const w = await world();
    const other = nextPhone();
    await customerIn(db, w.a.ctx, { phone: other });
    const r = await call(prefsPatch, { method: "PATCH", cookie: w.cookieCustomerA, body: { smsOptOut: true } });
    expect(r.status).toBe(200);
    const [mine] = await db.select().from(customers).where(eq(customers.phone, w.phoneA));
    const [theirs] = await db.select().from(customers).where(eq(customers.phone, other));
    expect([mine!.smsOptOut, theirs!.smsOptOut]).toEqual([true, false]);
    // No way to name another person: extra fields are refused.
    expect((await call(prefsPatch, { method: "PATCH", cookie: w.cookieCustomerA, body: { smsOptOut: false, phone: other } })).status).toBe(422);
    expect((await call(prefsGet, { method: "GET" })).status).toBe(401);
  });

  it("notification payloads hold only the recipient's own account data", async () => {
    const w = await world();
    await customerIn(db, w.a.ctx, { name: "Autre Client" });
    await dispatchDomainEvents(db);
    const rows = await db.query.notifications.findMany();
    const credit = rows.find((n) => n.template === "credit")!;
    expect(credit.recipientPhone).toBe(w.phoneA);
    const payload = JSON.stringify(credit.payload);
    expect(payload).toContain("Zineb Alami");
    expect(payload).not.toContain("Autre Client");
    expect(payload).not.toContain(w.a.ctx.userId);
  });
});

describe("analytics never stores personal or financial data (§52)", () => {
  it("drops phones, names, amounts, free text and unknown events", async () => {
    const w = await world();
    const ok = await call(eventsRoute, {
      cookie: w.cookieA,
      body: { name: "flow_completed", props: { flow: "credit", ms: 4200, phone: "+212661234567", name: "Zineb Alami", amount: 7700, replayed: false } },
    });
    expect(ok.status).toBe(200);
    const bad = await call(eventsRoute, { cookie: w.cookieA, body: { name: "otp_entered", props: { code: "123456" } } });
    expect(bad.status).toBe(422);
    const all = await db.select().from(productEvents);
    const stored = JSON.stringify(all);
    expect(stored).not.toMatch(/212661234567|Zineb|Alami|\+212/);
    const flow = all.find((e) => e.name === "flow_completed")!;
    expect(flow.props).toEqual({ flow: "credit", ms: 4200, replayed: false });
    expect(sanitizeProps({ flow: "a b", ms: -1, taps: 1.5, code: "UPPER", amount: 5 })).toEqual({});
    // Server-side events exist for the core flows and carry no amounts.
    const names = new Set(all.map((e) => e.name));
    expect(names.has("customer_created")).toBe(true);
    expect(names.has("credit_posted")).toBe(true);
    expect(stored).not.toContain("7700");
  });

  it("the health probe exposes nothing", async () => {
    const r = await healthRoute();
    expect(await r.json()).toEqual({ data: { ok: true } });
  });
});
