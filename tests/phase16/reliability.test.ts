import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts, domainEvents, integrityFindings, jobRuns, ledgerTransactions, payments } from "@/server/db/schema";
import { GET as live } from "@/app/api/health/live/route";
import { GET as ready } from "@/app/api/health/ready/route";
import { GET as health } from "@/app/api/health/route";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { GET as reliabilityRoute } from "@/app/api/admin/reliability/route";
import { consume } from "@/server/resilience/rate-limit";
import { breakerStates, CircuitOpenError, withBreaker } from "@/server/resilience/breaker";
import { TimeoutError, withTimeout } from "@/server/resilience/timeout";
import { runJob, jobHealth } from "@/server/jobs/runner";
import { runIntegrityChecks } from "@/server/integrity/checks";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { initiatePayment } from "@/server/domain/payments";
import { setPaymentProviderForTests, type PaymentProviderAdapter } from "@/integrations/payments/provider";
import { SandboxProvider } from "@/integrations/payments/sandbox";
import { traceFromHeader } from "@/server/observability/context";
import { AppError } from "@/server/errors";
import { actorFor, adminSession, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor } from "../helpers";

/**
 * Phase 16 reliability: health semantics, tracing, distributed rate limits,
 * circuit breakers, timeouts, the job runner, integrity monitoring, provider
 * resilience and financial concurrency. PGlite (in process) here; the same
 * financial properties under true parallelism on PostgreSQL 16 are in
 * tests/phase16/pg.load.test.ts.
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
afterEach(() => {
  setPaymentProviderForTests(undefined);
  vi.unstubAllEnvs();
});

const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });
const pay = (amountMinor: number) => ({ amountMinor, method: "cash" as const, operationId: op(), notify: false });
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : e instanceof Error ? e.name : String(e);
  }
};

describe("health: liveness, readiness, deep health (§9–§10)", () => {
  it("liveness touches nothing; readiness checks the database and schema only; no internals leak", async () => {
    expect((await live()).status).toBe(200);
    const r = await ready();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ data: { ok: true, checks: { database: "ok", schema: "ok" } } });
    const legacy = await health(new Request("https://kredi.test/api/health?ready=1"));
    expect(legacy.status).toBe(200);
    // SMS and payments are NOT CONFIGURED in this environment: readiness stays OK.
    vi.stubEnv("SMS_PROVIDER", "none");
    expect((await ready()).status).toBe(200);
    expect(JSON.stringify(await (await ready()).json())).not.toMatch(/postgres|password|stack|host/i);
  });

  it("deep health (admin) reports jobs, webhooks, integrity and circuits, and per-route p50/p95/p99", async () => {
    const { cookie } = await adminSession(db, "platform_owner");
    const res = await call(reliabilityRoute, { method: "GET", cookie });
    expect(res.status).toBe(200);
    const d = res.json.data as Record<string, unknown>;
    expect(Object.keys(d).sort()).toEqual(["api", "circuits", "integrity", "jobs", "routes", "webhooks"]);
  });
});

describe("tracing and structured logs (§7–§8)", () => {
  it("continues an incoming W3C trace, returns trace headers, and every log line carries request, trace, actor and shop ids", async () => {
    const { ctx } = await merchantWithShop(db, "Trace", null);
    const c = await customerIn(db, ctx);
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(l));
    vi.stubEnv("KREDI_DB", "memory");
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const headers = new Headers({ host: "kredi.test", origin: "https://kredi.test", "content-type": "application/json", cookie: await sessionCookieFor(db, ctx.userId), traceparent: `00-${traceId}-00f067aa0ba902b7-01` });
    const res = await creditRoute(new Request(`https://kredi.test/api/accounts/${c.id}/credit`, { method: "POST", headers, body: JSON.stringify({ ...credit(1_000), unexpected: 1 }) }), { params: Promise.resolve({ id: c.id }) });
    expect(res.status).toBe(422);
    expect(res.headers.get("x-trace-id")).toBe(traceId);
    expect(res.headers.get("traceparent")).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    spy.mockRestore();
    // Domain events carry the request as correlation id.
    await postCredit(db, ctx, c.id, credit(500));
    const [e] = await db.select().from(domainEvents).where(eq(domainEvents.type, "CreditPosted"));
    expect(e!.version).toBe(1);
    // Any log line written inside a request context carries its ids.
    const { runWithContext, annotate } = await import("@/server/observability/context");
    const { log } = await import("@/server/log");
    const got: string[] = [];
    const spy2 = vi.spyOn(console, "error").mockImplementation((l: string) => void got.push(l));
    runWithContext({ requestId: "req-1", traceId, spanId: "00f067aa0ba902b7" }, () => {
      annotate({ actorId: ctx.userId, shopId: ctx.shop.id });
      log.error("test.ctx", { status: 500 });
    });
    spy2.mockRestore();
    expect(JSON.parse(got[0]!)).toMatchObject({ event: "test.ctx", requestId: "req-1", traceId, actorId: ctx.userId, shopId: ctx.shop.id, status: 500 });
    expect(traceFromHeader("00-00000000000000000000000000000000-00f067aa0ba902b7-01").parentSpanId).toBeNull();
    expect(traceFromHeader("garbage").traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it("log redaction: secrets, OTPs, tokens and keys never reach a log line", async () => {
    const { log } = await import("@/server/log");
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(l));
    log.error("test.redaction", { otp: "123456", token: "tok-SECRET-1", apiKey: "kr_live_x", keyHash: "hash-SECRET-2", secret: "SECRET-3", authorization: "Bearer x", nested: { password: "pw-SECRET-4", signature: "SECRET-5" }, errorCode: "VALIDATION" });
    spy.mockRestore();
    const line = lines.join("");
    for (const v of ["123456", "SECRET", "kr_live_x", "Bearer x"]) expect(line).not.toContain(v);
    expect(line).toContain("VALIDATION");
  });
});

describe("rate limiting across instances (§25, §60)", () => {
  it("the shared counter is exact under concurrency: exactly `limit` requests pass", async () => {
    const results = await Promise.all(Array.from({ length: 60 }, () => consume(db, "t:burst", 25, 60)));
    expect(results.filter((r) => r.allowed)).toHaveLength(25);
    expect(results.filter((r) => !r.allowed).every((r) => r.retryAfterSec >= 1)).toBe(true);
  });

  it("a person over the write budget gets 429 + Retry-After; the money action is not executed", async () => {
    const { ctx } = await merchantWithShop(db, "Limits", null);
    const c = await customerIn(db, ctx);
    const cookie = await sessionCookieFor(db, ctx.userId);
    await db.execute(sql`insert into rate_limit_counters (bucket, window_start, count) values (${`u:${ctx.userId}:w`}, to_timestamp(floor(extract(epoch from now()) / 60) * 60), 300)`);
    const r = await call(creditRoute, { cookie, body: credit(1_000), params: { id: c.id } });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id))).toHaveLength(0);
  });
});

describe("circuit breaker and timeouts (§23–§24, §34, §62)", () => {
  it("opens after consecutive failures, fails fast, half-opens after the cooldown, closes on success", async () => {
    let t = 0;
    const now = () => t;
    const boom = () => Promise.reject(new Error("down"));
    for (let i = 0; i < 3; i++) await expect(withBreaker("test", boom, { threshold: 3, cooldownMs: 1_000 }, now)).rejects.toThrow("down");
    let called = 0;
    await expect(withBreaker("test", async () => (called++, 1), { threshold: 3, cooldownMs: 1_000 }, now)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(called).toBe(0);
    t = 1_500;
    expect(await withBreaker("test", async () => (called++, 1), { threshold: 3, cooldownMs: 1_000 }, now)).toBe(1);
    expect(breakerStates().find((b) => b.name === "test")!.state).toBe("closed");
  });

  it("withTimeout bounds a hanging call", async () => {
    const t = Date.now();
    await expect(withTimeout(new Promise(() => undefined), 50, "x")).rejects.toBeInstanceOf(TimeoutError);
    expect(Date.now() - t).toBeLessThan(1_000);
  });

  it("payment provider timeout: the payment is FAILED (never successful), nothing posted; then the circuit fails fast without calling the provider", async () => {
    vi.stubEnv("KREDI_PROVIDER_TIMEOUT_MS", "100");
    let calls = 0;
    const hanging: PaymentProviderAdapter = { ...new SandboxProvider(), name: "sandbox", testMode: true, createPayment: () => (calls++, new Promise(() => undefined)), getPayment: async () => null, parseWebhook: () => ({ ok: false, reason: "malformed" }) };
    setPaymentProviderForTests(hanging);
    const shop = await merchantWithShop(db, "Pay", null);
    const phone = nextPhone();
    const account = await customerIn(db, shop.ctx, { phone });
    await postCredit(db, shop.ctx, account.id, credit(50_000));
    const customer = await actorFor(db, phone);
    for (let i = 0; i < 5; i++) expect(await codeOf(initiatePayment(db, customer, { accountId: account.id, amountMinor: 1_000, idempotencyKey: op() }))).toBe("PAYMENT_PROVIDER_ERROR");
    expect(calls).toBe(5);
    expect(await codeOf(initiatePayment(db, customer, { accountId: account.id, amountMinor: 1_000, idempotencyKey: op() }))).toBe("PAYMENT_PROVIDER_ERROR");
    expect(calls).toBe(5); // circuit open: provider not called
    const rows = await db.select().from(payments);
    expect(rows.every((p) => p.status === "failed" && p.ledgerStatus === "not_posted")).toBe(true);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, account.id));
    expect(acc!.balanceMinor).toBe(50_000);
  });
});

describe("queue failure: poison event (§20)", () => {
  it("one event that cannot be dispatched no longer blocks the others; after 5 failures it is a visible dead letter", async () => {
    const { ctx } = await merchantWithShop(db, "Poison", null);
    const c = await customerIn(db, ctx);
    // A malformed event at the head of the queue (payload references a transaction that does not exist).
    await db.insert(domainEvents).values({ shopId: ctx.shop.id, type: "CreditPosted", aggregateType: "ledger_transaction", aggregateId: c.id, payload: { accountId: "not-a-uuid", notifyRequested: true }, createdAt: new Date(Date.now() - 60_000) });
    await postCredit(db, ctx, c.id, { ...credit(1_000), notify: true });
    const { dispatchDomainEvents, MAX_DISPATCH_ATTEMPTS } = await import("@/server/domain/notifications");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const spyW = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = await dispatchDomainEvents(db);
    for (let i = 1; i < MAX_DISPATCH_ATTEMPTS + 2; i++) await dispatchDomainEvents(db);
    spy.mockRestore();
    spyW.mockRestore();
    expect(first.failed).toBe(1);
    expect(first.queued).toBeGreaterThan(0); // the healthy events behind it went through
    const rows = await db.select().from(domainEvents);
    const poison = rows.find((r) => (r.payload as { accountId?: string }).accountId === "not-a-uuid")!;
    expect(poison.publishedAt).toBeNull();
    expect(poison.dispatchAttempts).toBe(MAX_DISPATCH_ATTEMPTS);
    expect(poison.dispatchError).toBeTruthy();
    expect(rows.filter((r) => r.id !== poison.id).every((r) => r.publishedAt !== null)).toBe(true);
  });
});

describe("job runner (§21)", () => {
  it("records each run; never runs a job twice at once; a crashed run is closed after its timeout; failures are recorded", async () => {
    let release!: () => void;
    const slow = runJob(db, "maintenance", () => new Promise<string>((r) => (release = () => r("done"))));
    await new Promise((r) => setTimeout(r, 50));
    expect((await runJob(db, "maintenance", async () => "second")).status).toBe("skipped");
    release();
    expect((await slow).status).toBe("succeeded");
    const failed = await runJob(db, "maintenance", async () => {
      throw new Error("boom");
    });
    expect(failed.status).toBe("failed");
    // A run whose process died: still 'running' past its timeout → closed by the next start.
    await db.insert(jobRuns).values({ job: "webhooks", timeoutAt: new Date(Date.now() - 1_000) });
    expect((await runJob(db, "webhooks", async () => 1)).status).toBe("succeeded");
    const runs = await db.select().from(jobRuns).where(eq(jobRuns.job, "webhooks"));
    expect(runs.map((r) => [r.status, r.error]).sort()).toEqual([["failed", "timed_out"], ["succeeded", null]]);
    const h = await jobHealth(db);
    expect(h.find((j) => j.job === "maintenance")!.lastStatus).toBe("failed");
    expect(h.find((j) => j.job === "integrity")!.stale).toBe(true);
  });
});

describe("data integrity monitoring (§65–§67)", () => {
  it("a clean ledger has no findings", async () => {
    const { ctx } = await merchantWithShop(db, "Clean", null);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(3_000));
    await recordPayment(db, ctx, c.id, pay(1_000));
    const r = await runIntegrityChecks(db);
    expect(r.checks.every((x) => !x.error)).toBe(true);
    expect(r.newFindings).toBe(0);
  });

  it("detects injected corruption (balance drift, chain break), with a reference, de-duplicated across runs, and repairs NOTHING; a cross-tenant row cannot even be written", async () => {
    const { ctx } = await merchantWithShop(db, "Corrupt", null);
    const other = await merchantWithShop(db, "Other", null);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(3_000));
    await postCredit(db, ctx, c.id, credit(2_000));
    // Simulate corruption behind the application's back (triggers disabled only for the injection).
    await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
    await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
    await db.execute(sql`update customer_accounts set balance_minor = balance_minor + 700 where id = ${c.id}`);
    await db.execute(sql`update ledger_transactions set balance_after_minor = balance_after_minor + 1 where account_id = ${c.id} and account_seq = 1`);
    // Moving a ledger row to another tenant is refused by the composite foreign key (account_id, shop_id), even with triggers off.
    await expect(db.execute(sql`update ledger_transactions set shop_id = ${other.ctx.shop.id} where account_id = ${c.id} and account_seq = 2`)).rejects.toThrow();
    await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
    await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
    const before = await db.select().from(ledgerTransactions);
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(l));
    const r1 = await runIntegrityChecks(db);
    spy.mockRestore();
    const checks = (await db.select().from(integrityFindings)).map((f) => f.check).sort();
    expect(checks).toEqual(["balance_mismatch", "ledger_chain_break"]);
    expect(r1.openCritical).toBe(2);
    expect(lines.filter((l) => l.includes('"integrity.violation"') && /"reference":"INT-/.test(l))).toHaveLength(2);
    const r2 = await runIntegrityChecks(db);
    expect(r2.newFindings).toBe(0);
    expect(await db.select().from(integrityFindings)).toHaveLength(2);
    // Nothing repaired.
    expect(await db.select().from(ledgerTransactions)).toEqual(before);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, c.id));
    expect(acc!.balanceMinor).toBe(5_700);
  });

  it("incremental scope only looks at accounts active since the given time", async () => {
    const { ctx } = await merchantWithShop(db, "Inc", null);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(1_000));
    await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
    await db.execute(sql`update customer_accounts set balance_minor = 1, last_activity_at = now() - interval '3 days' where id = ${c.id}`);
    await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
    expect((await runIntegrityChecks(db, { since: new Date(Date.now() - 86_400_000) })).newFindings).toBe(0);
    expect((await runIntegrityChecks(db)).newFindings).toBe(1);
  });
});

describe("financial concurrency on one account (§17–§18)", () => {
  it("credits, payments and duplicate retries racing on the same account: exact balance, unbroken chain, one effect per operation id", async () => {
    const { ctx } = await merchantWithShop(db, "Race", null);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(100_000));
    const ops = [
      ...Array.from({ length: 15 }, () => ({ kind: "credit" as const, body: credit(700) })),
      ...Array.from({ length: 15 }, () => ({ kind: "pay" as const, body: pay(300) })),
    ];
    // Every operation sent 3 times concurrently (client retries after lost responses).
    const sends = ops.flatMap((o) => [o, o, o]).sort(() => Math.random() - 0.5);
    const res = await Promise.allSettled(sends.map((o) => (o.kind === "credit" ? postCredit(db, ctx, c.id, o.body) : recordPayment(db, ctx, c.id, o.body))));
    expect(res.filter((r) => r.status === "rejected")).toHaveLength(0);
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id));
    expect(rows).toHaveLength(31);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, c.id));
    expect(acc!.balanceMinor).toBe(100_000 + 15 * 700 - 15 * 300);
    expect((await runIntegrityChecks(db)).newFindings).toBe(0);
  });
});

describe("migration safety (§52)", () => {
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { idx: number; tag: string; when: number }[] };
  it("journal times strictly increase (the migrator silently skips older ones) and every SQL file is journaled", () => {
    for (let i = 1; i < journal.entries.length; i++) expect(journal.entries[i]!.when, journal.entries[i]!.tag).toBeGreaterThan(journal.entries[i - 1]!.when);
    const tags = new Set(journal.entries.map((e) => e.tag));
    for (const f of readdirSync("drizzle").filter((f) => f.endsWith(".sql"))) expect(tags.has(f.replace(/\.sql$/, "")), f).toBe(true);
  });
  it("no type or table is created twice across migrations; migrations since Phase 13 are additive", () => {
    const seen = new Map<string, string>();
    for (const e of journal.entries) {
      const text = readFileSync(`drizzle/${e.tag}.sql`, "utf8");
      for (const m of text.matchAll(/CREATE (TYPE|TABLE) "?(?:public"?\.)?"?([a-z_]+)"?/gi)) {
        const k = `${m[1]!.toUpperCase()} ${m[2]}`;
        expect(seen.get(k), `${k} in ${e.tag} already created in ${seen.get(k)}`).toBeUndefined();
        seen.set(k, e.tag);
      }
      if (e.idx >= 13) expect(text, e.tag).not.toMatch(/\bdrop\s+(table|column|type|schema)\b|^\s*truncate\b/im);
    }
  });
});
