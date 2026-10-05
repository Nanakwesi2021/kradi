import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, exportJobs, shops } from "@/server/db/schema";
import { GET as reportGet } from "@/app/api/admin/reports/[kind]/route";
import { GET as dashGet } from "@/app/api/admin/dashboard/route";
import * as exportsR from "@/app/api/admin/exports/route";
import { GET as exportDownload } from "@/app/api/admin/exports/[id]/route";
import { GET as txSearch } from "@/app/api/admin/transactions/route";
import { postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { processExportJobs, cell } from "@/server/admin/exports";
import { zonedMidnight } from "@/server/admin/util";
import { call, customerIn, freshDb, merchantWithShop, op } from "../helpers";
import { admin } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
type H = Parameters<typeof call>[0];
const h = (x: unknown) => x as H;
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });

/** Moves a ledger row's timestamps (test fixture only; the trigger forbids updates, so it is disabled for this statement). */
async function backdate(id: string, at: Date) {
  await db.execute(sql`alter table ledger_transactions disable trigger ledger_transactions_immutable`);
  await db.execute(sql`update ledger_transactions set created_at = ${at.toISOString()}::timestamptz, posted_at = ${at.toISOString()}::timestamptz where id = ${id}`);
  await db.execute(sql`alter table ledger_transactions enable trigger ledger_transactions_immutable`);
}

async function dataset() {
  const a = await merchantWithShop(db, "Shop Casa", null);
  const b = await merchantWithShop(db, "Shop Paris", null);
  await db.update(shops).set({ timezone: "Europe/Paris" }).where(eq(shops.id, b.ctx.shop.id));
  const ca = await customerIn(db, a.ctx);
  const cb = await customerIn(db, b.ctx);
  const t1 = await postCredit(db, a.ctx, ca.id, credit(10_000));
  const t2 = await postCredit(db, a.ctx, ca.id, credit(5_000));
  await recordPayment(db, a.ctx, ca.id, { amountMinor: 3_000, method: "cash", operationId: op(), notify: false });
  await reverseTransaction(db, a.ctx, t2.transaction.id, { reason: "duplicate", operationId: op() });
  const t3 = await postCredit(db, b.ctx, cb.id, credit(7_000));
  // 2026-10-01 23:30 in Casablanca (UTC+1) = 22:30 UTC = 00:30 on 10-02 in Paris (UTC+2).
  await backdate(t1.transaction.id, new Date("2026-10-01T22:30:00Z"));
  await backdate(t3.transaction.id, new Date("2026-10-01T22:30:00Z"));
  return { a, b, ca, cb };
}

describe("reports equal the authoritative ledger (§44, §68)", () => {
  it("transaction volume and outstanding credit match direct ledger queries; outstanding ≠ credit posted", async () => {
    const d = await dataset();
    const { cookie } = await admin(db, "analytics_admin");
    const r = (await call(h(reportGet), { method: "GET", cookie, params: { kind: "transaction_volume" }, path: "/api/x?from=2026-09-01&to=2026-12-31" })).json.data as { totals: Record<string, number>; timezone: string };
    const [direct] = await db.execute(sql`select count(*)::int n,
      coalesce(sum(amount_minor) filter (where type='credit'),0) credit, coalesce(sum(amount_minor) filter (where type='payment'),0) pay,
      coalesce(sum(amount_minor) filter (where type='reversal'),0) rev, coalesce(sum(effect_minor),0) net from ledger_transactions`).then((x) => (x as unknown as { rows: unknown[] }).rows as { n: number; credit: string; pay: string; rev: string; net: string }[]);
    expect(r.totals).toEqual({ transactions: direct!.n, credit_minor: Number(direct!.credit), payments_minor: Number(direct!.pay), reversals_minor: Number(direct!.rev), net_change_minor: Number(direct!.net) });
    expect(r.timezone).toBe("Africa/Casablanca");
    const o = (await call(h(reportGet), { method: "GET", cookie, params: { kind: "outstanding_credit" } })).json.data as { totals: { outstanding_minor: number } };
    const [bal] = ((await db.execute(sql`select (select coalesce(sum(balance_minor),0) from customer_accounts) s, (select coalesce(sum(effect_minor),0) from ledger_transactions) l`)) as unknown as { rows: unknown[] }).rows as { s: string; l: string }[];
    expect(o.totals.outstanding_minor).toBe(Number(bal!.s));
    expect(Number(bal!.s)).toBe(Number(bal!.l));
    // 100 + 50 + 70 credited, 30 paid, 50 reversed → 140 outstanding, while 220 was "credit posted".
    expect(o.totals.outstanding_minor).toBe(14_000);
    expect(r.totals.credit_minor).toBe(22_000);
    // As of the end of 2026-10-01 (Casablanca): only the backdated rows count.
    const asOf = (await call(h(reportGet), { method: "GET", cookie, params: { kind: "outstanding_credit" }, path: "/api/x?asOf=2026-10-01" })).json.data as { totals: { outstanding_minor: number } };
    expect(asOf.totals.outstanding_minor).toBe(17_000);
    expect(d).toBeTruthy();
  });

  it("days follow the right timezone: platform (Casablanca) vs one shop (Paris), boundaries exact", async () => {
    const d = await dataset();
    const { cookie } = await admin(db, "analytics_admin");
    const platformDay = (await call(h(reportGet), { method: "GET", cookie, params: { kind: "transaction_volume" }, path: "/api/x?from=2026-10-01&to=2026-10-01" })).json.data as { rows: { day: string; transactions: number }[] };
    expect(platformDay.rows).toEqual([expect.objectContaining({ day: "2026-10-01", transactions: 2 })]);
    const parisDay = (await call(h(reportGet), { method: "GET", cookie, params: { kind: "transaction_volume" }, path: `/api/x?shopId=${d.b.ctx.shop.id}&from=2026-10-02&to=2026-10-02` })).json.data as { rows: { day: string; transactions: number }[]; timezone: string };
    expect(parisDay.timezone).toBe("Europe/Paris");
    expect(parisDay.rows).toEqual([expect.objectContaining({ day: "2026-10-02", transactions: 1 })]);
    expect(zonedMidnight("2026-10-02", "Africa/Casablanca").toISOString()).toBe("2026-10-01T23:00:00.000Z");
    expect(zonedMidnight("2026-03-29", "Europe/Paris").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(zonedMidnight("2026-03-30", "Europe/Paris").toISOString()).toBe("2026-03-29T22:00:00.000Z"); // DST
  });

  it("dashboard figures come from the same sources (today, outstanding, merchants)", async () => {
    await dataset();
    const { cookie } = await admin(db, "support_admin");
    const dsh = (await call(h(dashGet), { method: "GET", cookie })).json.data as { merchants: { total: number; active: number }; outstandingMinor: number; today: { transactions: number; creditMinor: number; paymentsMinor: number } };
    expect(dsh.merchants).toMatchObject({ total: 2, active: 2 });
    expect(dsh.outstandingMinor).toBe(14_000);
    // Today (not backdated): credit 50, payment 30, reversal → 3 rows.
    expect(dsh.today).toEqual({ transactions: 3, creditMinor: 5_000, paymentsMinor: 3_000 });
  });

  it("transaction search: filters and keyset pagination cover every row exactly once", async () => {
    const { ctx } = await merchantWithShop(db, "Busy", null);
    const c = await customerIn(db, ctx);
    for (let i = 0; i < 60; i++) await postCredit(db, ctx, c.id, credit(100 + i));
    const { cookie } = await admin(db, "finance_admin");
    const seen = new Set<string>();
    let next: string | null = null;
    do {
      const page = (await call(h(txSearch), { method: "GET", cookie, path: `/api/x?shopId=${ctx.shop.id}${next ? `&cursor=${next}` : ""}` })).json.data as { items: { id: string }[]; next: string | null };
      for (const i of page.items) seen.add(i.id);
      next = page.next;
    } while (next);
    expect(seen.size).toBe(60);
    const credits = (await call(h(txSearch), { method: "GET", cookie, path: `/api/x?shopId=${ctx.shop.id}&type=payment` })).json.data as { items: unknown[] };
    expect(credits.items).toHaveLength(0);
  });
});

describe("exports (§41–43)", () => {
  it("async job → ready → CSV equals the report; requester-only download; audited; formulas neutralised", async () => {
    await dataset();
    const fin = await admin(db, "finance_admin");
    const other = await admin(db, "finance_admin");
    const req = await call(h(exportsR.POST), { cookie: fin.cookie, body: { kind: "report:transaction_volume", filters: { from: "2026-09-01", to: "2026-12-31" } } });
    const id = (req.json.data as { id: string }).id;
    expect((await db.select().from(exportJobs).where(eq(exportJobs.id, id)))[0]!.status).toBe("requested");
    await processExportJobs(db);
    const dl = await exportDownload(new Request("https://kredi.test/x", { headers: { cookie: fin.cookie } }), { params: Promise.resolve({ id }) });
    const bytes = new Uint8Array(await dl.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM so Excel reads Arabic/French correctly
    const csv = new TextDecoder().decode(bytes);
    expect(dl.headers.get("content-type")).toContain("text/csv");
    expect(csv.startsWith("day,transactions,credit_mad")).toBe(true);
    expect(csv).toMatch(/TOTAL,5,220\.00,30\.00,50\.00,140\.00/);
    const stranger = await exportDownload(new Request("https://kredi.test/x", { headers: { cookie: other.cookie } }), { params: Promise.resolve({ id }) });
    expect(stranger.status).toBe(404);
    const actions = (await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, fin.actor.userId))).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["admin.export_requested", "admin.export_downloaded"]));
    expect([cell("=HYPERLINK(1)"), cell("-5"), cell("+2126"), cell('a,"b"')]).toEqual(["'=HYPERLINK(1)", "-5", "'+2126", '"a,""b"""']);
  });

  it("personal data needs report.export_pii (and step-up); without it phone numbers never leave", async () => {
    await dataset();
    const fin = await admin(db, "finance_admin");
    const pii = await call(h(exportsR.POST), { cookie: fin.cookie, body: { kind: "customers", filters: {} } });
    expect([pii.status, pii.json.error?.details?.permission]).toEqual([403, "report.export_pii"]);
    const tx = await call(h(exportsR.POST), { cookie: fin.cookie, body: { kind: "transactions", filters: {}, includePersonalData: false } });
    await processExportJobs(db);
    const id = (tx.json.data as { id: string }).id;
    const csv = await (await exportDownload(new Request("https://kredi.test/x", { headers: { cookie: fin.cookie } }), { params: Promise.resolve({ id }) })).text();
    expect(csv).not.toMatch(/\+2126\d{8}/);
    expect(csv.split("\r\n")[0]).toBe("reference,created_at,merchant,shop,customer,type,amount_mad,currency,source");
    const owner = await admin(db, "platform_owner");
    const ok = await call(h(exportsR.POST), { cookie: owner.cookie, body: { kind: "customers", filters: {} } });
    await processExportJobs(db);
    const csv2 = await (await exportDownload(new Request("https://kredi.test/x", { headers: { cookie: owner.cookie } }), { params: Promise.resolve({ id: (ok.json.data as { id: string }).id }) })).text();
    expect(csv2).toMatch(/\+2126\d{8}/);
    const [job] = await db.select().from(exportJobs).where(eq(exportJobs.id, (ok.json.data as { id: string }).id));
    expect(job!.includesPersonalData).toBe(true);
  });
});
