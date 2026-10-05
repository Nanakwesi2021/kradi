import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, customerAccounts, ledgerTransactions } from "@/server/db/schema";
import { POST as customersPost, GET as customersGet } from "@/app/api/customers/route";
import { GET as similarGet } from "@/app/api/customers/similar/route";
import { GET as accountGet, PATCH as accountPatch } from "@/app/api/accounts/[id]/route";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { POST as paymentRoute } from "@/app/api/accounts/[id]/payment/route";
import { createCustomer, getAccount, searchAccounts, updateCustomer } from "@/server/domain/customers";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { AppError } from "@/server/errors";
import { foldName, namesLookAlike } from "@/lib/search";
import { call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });

describe("customer creation (§8) and duplicate detection (§9)", () => {
  it("creates with name + phone only, through the API, with the shop default limit", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout A", 30_000);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const r = await call(customersPost, { cookie, body: { name: "Naima Alaoui", phone: "0661 22 33 44" } });
    expect(r.status).toBe(200);
    const a = r.json.data as { id: string; phone: string; creditLimitMinor: number; balanceMinor: number; label: string };
    expect(a.phone).toBe("+212661223344");
    expect(a.creditLimitMinor).toBe(30_000);
    expect(a.balanceMinor).toBe(0);
    expect(a.label).toBe("settled");
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, a.id), eq(auditLogs.action, "customer.created")));
    expect(audit).toHaveLength(1);
  });

  it("same phone in the same shop is a hard stop that returns the existing account, whatever the name", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const first = await call(customersPost, { cookie, body: { name: "Ahmed Benali", phone: "0662000001" } });
    const id = (first.json.data as { id: string }).id;
    await postCredit(db, ctx, id, credit(30_000));
    // "Ahmed" with the same phone: not a new account.
    const dup = await call(customersPost, { cookie, body: { name: "Ahmed", phone: "+212662000001", allowSimilar: true } });
    expect([dup.status, dup.json.error?.code]).toEqual([409, "DUPLICATE_CUSTOMER"]);
    expect(dup.json.error?.details?.existing).toEqual({ id, name: "Ahmed Benali", balanceMinor: 30_000 });
    const n = await db.select({ n: sql<number>`count(*)::int` }).from(customerAccounts).where(eq(customerAccounts.shopId, ctx.shop.id));
    expect(n[0]!.n).toBe(1);
  });

  it("a similar name with another phone is a soft stop; the merchant can confirm it is someone else", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    await call(customersPost, { cookie, body: { name: "Hassan Benali", phone: nextPhone() } });
    for (const name of ["Hassan Benaly", "hassan  BENALI", "Hassan"]) {
      const r = await call(customersPost, { cookie, body: { name, phone: nextPhone() } });
      expect([r.status, r.json.error?.code], name).toEqual([409, "SIMILAR_CUSTOMER"]);
      const c = (r.json.error?.details?.candidates as { name: string; phoneEnd: string }[])[0]!;
      expect(c.name).toBe("Hassan Benali");
      expect(c.phoneEnd).toMatch(/^\d{4}$/); // never the full number
    }
    const confirmed = await call(customersPost, { cookie, body: { name: "Hassan", phone: nextPhone(), allowSimilar: true } });
    expect(confirmed.status).toBe(200);
    // A clearly different name passes without a prompt.
    expect((await call(customersPost, { cookie, body: { name: "Fatima Zahra", phone: nextPhone() } })).status).toBe(200);
    // The pre-check endpoint answers the same thing.
    const pre = await call(similarGet, { method: "GET", cookie, path: "/api/customers/similar?name=Hassan%20Benalli" });
    expect((pre.json.data as { items: unknown[] }).items.length).toBeGreaterThan(0);
  });

  it("Arabic names: hamza, ta marbuta and vowel marks do not create a 'different' customer", async () => {
    const { ctx } = await merchantWithShop(db);
    await customerIn(db, ctx, { name: "فاطمة الزهراء", checkSimilar: true });
    expect(await codeOf(customerIn(db, ctx, { name: "فاطمه الزهراء", checkSimilar: true }))).toBe("SIMILAR_CUSTOMER");
    await customerIn(db, ctx, { name: "أحمد", checkSimilar: true });
    expect(await codeOf(customerIn(db, ctx, { name: "احمد", checkSimilar: true }))).toBe("SIMILAR_CUSTOMER");
  });

  it("the same phone in another shop is allowed and reveals nothing about the first shop", async () => {
    const a = await merchantWithShop(db, "A");
    const b = await merchantWithShop(db, "B");
    const phone = nextPhone();
    await customerIn(db, a.ctx, { name: "Si Mohamed", phone });
    const cookieB = await sessionCookieFor(db, b.ctx.userId);
    const r = await call(customersPost, { cookie: cookieB, body: { name: "Mohamed", phone } });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.json)).not.toContain("Si Mohamed");
  });
});

describe("customer search (§6)", () => {
  it("finds by folded name in French and Arabic, by phone digits, and by reference; tenant-scoped", async () => {
    const a = await merchantWithShop(db, "A");
    const b = await merchantWithShop(db, "B");
    const helene = await customerIn(db, a.ctx, { name: "Hélène Martin", phone: "+212661112233" });
    const fatima = await customerIn(db, a.ctx, { name: "فاطمة بناني" });
    await customerIn(db, b.ctx, { name: "Hélène de B" });
    const t = await postCredit(db, a.ctx, fatima.id, credit(1_000));

    const names = async (q: string) => (await searchAccounts(db, a.ctx, { q })).items.map((x) => x.name);
    expect(await names("helene")).toEqual(["Hélène Martin"]);
    expect(await names("HÉLÈNE")).toEqual(["Hélène Martin"]);
    expect(await names("فاطمه")).toEqual(["فاطمة بناني"]);
    expect(await names("فَاطِمَة")).toEqual(["فاطمة بناني"]);
    expect(await names("0661 11 22")).toEqual(["Hélène Martin"]);
    const byRef = await searchAccounts(db, a.ctx, { q: t.transaction.reference.toLowerCase() });
    expect(byRef.items.map((x) => x.id)).toEqual([fatima.id]);
    expect(byRef.matchedReference).toBe(t.transaction.reference);
    // B never sees A's Hélène, even by A's reference.
    expect((await searchAccounts(db, b.ctx, { q: "helene" })).items.map((x) => x.name)).toEqual(["Hélène de B"]);
    expect((await searchAccounts(db, b.ctx, { q: t.transaction.reference })).items).toHaveLength(0);
    expect(helene.id).toBeTruthy();
  });

  it("cursor pagination walks 120 customers exactly once (balance order and name order)", async () => {
    const { ctx } = await merchantWithShop(db, "A", null);
    const ids: string[] = [];
    for (let i = 0; i < 120; i++) {
      const c = await customerIn(db, ctx, { name: `Client ${String(i).padStart(3, "0")}` });
      ids.push(c.id);
      if (i % 3 === 0) await postCredit(db, ctx, c.id, credit(1_000 * (i % 7) + 100)); // ties on purpose
    }
    for (const q of [undefined, "client"]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await searchAccounts(db, ctx, { q, cursor, limit: 25 });
        seen.push(...page.items.map((x) => x.id));
        cursor = page.nextCursor ?? undefined;
        pages++;
      } while (cursor && pages < 20);
      expect(new Set(seen).size, `q=${q}`).toBe(120);
      expect(seen.length, `q=${q}`).toBe(120);
    }
    // Through the API as well, with a tampered cursor falling back to page 1.
    const cookie = await sessionCookieFor(db, ctx.userId);
    const bad = await call(customersGet, { method: "GET", cookie, path: "/api/customers?cursor=not-a-cursor" });
    expect((bad.json.data as { items: unknown[] }).items).toHaveLength(20);
  });
});

describe("profile management (§17, §30) and restriction (§16)", () => {
  it("owner edits name and note; staff cannot; the balance never changes", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(4_200));
    const cookie = await sessionCookieFor(db, ctx.userId);
    const r = await call(accountPatch, { method: "PATCH", cookie, params: { id: c.id }, body: { name: "Hassan B.", notes: "Paie le vendredi" } });
    expect(r.status).toBe(200);
    expect((r.json.data as { name: string; notes: string; balanceMinor: number }).notes).toBe("Paie le vendredi");
    expect((r.json.data as { balanceMinor: number }).balanceMinor).toBe(4_200);
    // The note text is not copied into the audit log.
    const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.action, "customer.updated"));
    expect(JSON.stringify(audit!.metadata)).not.toContain("vendredi");

    const staff = await staffOf(db, ctx);
    const staffCookie = await sessionCookieFor(db, staff.userId);
    expect((await call(accountPatch, { method: "PATCH", cookie: staffCookie, params: { id: c.id }, body: { notes: "x" } })).status).toBe(403);
    // Balance and limit cannot be smuggled through this endpoint.
    for (const body of [{ balanceMinor: 0 }, { creditLimitMinor: 9_999_999 }, { notes: "<script>" }]) {
      expect((await call(accountPatch, { method: "PATCH", cookie, params: { id: c.id }, body })).status, JSON.stringify(body)).toBe(422);
    }
    expect((await getAccount(db, ctx, c.id)).balanceMinor).toBe(4_200);
  });

  it("a restricted account takes no new credit but can always be paid off", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(5_000));
    await updateCustomer(db, ctx, c.id, { status: "suspended", notes: undefined });
    expect((await getAccount(db, ctx, c.id)).label).toBe("suspended");
    const cookie = await sessionCookieFor(db, ctx.userId);
    const refused = await call(creditRoute, { cookie, params: { id: c.id }, body: { amountMinor: 100, operationId: op() } });
    expect(refused.json.error?.code).toBe("ACCOUNT_INACTIVE");
    const paid = await call(paymentRoute, { cookie, params: { id: c.id }, body: { amountMinor: 5_000, method: "cash", operationId: op() } });
    expect(paid.status).toBe(200);
    expect((await getAccount(db, ctx, c.id)).balanceMinor).toBe(0);
    await updateCustomer(db, ctx, c.id, { status: "active", notes: undefined });
    expect((await getAccount(db, ctx, c.id)).label).toBe("settled");
    const restricted = await db.select().from(auditLogs).where(eq(auditLogs.action, "customer.restricted"));
    expect(restricted).toHaveLength(1);
  });

  it("status labels: settled, owes, near limit, limit reached, over limit", async () => {
    const { ctx } = await merchantWithShop(db, "A", 10_000);
    const c = await customerIn(db, ctx);
    const label = async () => (await getAccount(db, ctx, c.id)).label;
    expect(await label()).toBe("settled");
    await postCredit(db, ctx, c.id, credit(1_000));
    expect(await label()).toBe("up_to_date");
    await postCredit(db, ctx, c.id, credit(7_000));
    expect(await label()).toBe("near_limit");
    await postCredit(db, ctx, c.id, credit(2_000));
    expect(await label()).toBe("limit_reached");
    await postCredit(db, ctx, c.id, { ...credit(500), overrideLimit: true, overrideReason: "Client de confiance" });
    expect(await label()).toBe("over_limit");
    await recordPayment(db, ctx, c.id, { amountMinor: 10_500, method: "cash", operationId: op(), notify: false });
    expect(await label()).toBe("settled");
  });

  it("GET account reads only this shop's account", async () => {
    const a = await merchantWithShop(db, "A");
    const b = await merchantWithShop(db, "B");
    const c = await customerIn(db, a.ctx);
    const r = await call(accountGet, { method: "GET", cookie: await sessionCookieFor(db, b.ctx.userId), params: { id: c.id } });
    expect(r.status).toBe(404);
  });
});

describe("name folding", () => {
  it("the SQL backfill in migration 0005 folds exactly like foldName()", async () => {
    const samples = ["Hélène MARTIN", "  Zoë   Ça  ", "فاطمة", "أحمد بنّاني", "إيمان", "آمنة", "مُصْطَفَى", "علـــي", "ٱلزهراء", "Ahmed Benali"];
    const { ctx } = await merchantWithShop(db);
    for (const name of samples) {
      const c = await createCustomer(db, ctx, { name, phone: nextPhone(), notify: false, allowSimilar: true });
      // Re-run the migration's expression on the stored display name and compare.
      const [row] = await db.execute(sql`
        select btrim(regexp_replace(lower(translate(regexp_replace(normalize(display_name, NFKD), '[\\u0300-\\u036f\\u064b-\\u065f\\u0670\\u0640]', '', 'g'), 'ٱىة', 'ايه')), '\\s+', ' ', 'g')) as folded, name_search
        from customer_accounts where id = ${c.id}`).then((r) => (r as unknown as { rows: { folded: string; name_search: string }[] }).rows);
      expect(row!.folded, name).toBe(row!.name_search);
      expect(row!.name_search).toBe(foldName(name));
    }
    expect(namesLookAlike("Ahmed", "Ahmed Benali")).toBe(true);
    expect(namesLookAlike("Ahmed Benali", "Karim Idrissi")).toBe(false);
  });

  it("customer creation leaves the ledger untouched", async () => {
    const { ctx } = await merchantWithShop(db);
    await customerIn(db, ctx);
    expect(await db.select().from(ledgerTransactions)).toHaveLength(0);
  });
});
