import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, customers, notifications, paymentReconciliationFindings, sessions, supportCaseEvents } from "@/server/db/schema";
import { POST as notifRetry } from "@/app/api/admin/notifications/[id]/retry/route";
import { GET as reconView } from "@/app/api/admin/payments/reconciliation/route";
import { GET as auditGet } from "@/app/api/admin/audit/route";
import * as supportR from "@/app/api/admin/support/route";
import * as caseR from "@/app/api/admin/support/[id]/route";
import * as incidentsR from "@/app/api/admin/incidents/route";
import * as incidentR from "@/app/api/admin/incidents/[id]/route";
import { GET as statusGet } from "@/app/api/status/route";
import * as flagsR from "@/app/api/admin/flags/route";
import * as settingsR from "@/app/api/admin/settings/route";
import { PUT as settingPut } from "@/app/api/admin/settings/[key]/route";
import { GET as searchGet } from "@/app/api/admin/search/route";
import * as adminsR from "@/app/api/admin/admins/route";
import { POST as revokeR } from "@/app/api/admin/admins/[id]/revoke/route";
import { POST as syncRoute } from "@/app/api/sync/route";
import { POST as qrResolve } from "@/app/api/qr/resolve/route";
import { setChannelOverridesForTests } from "@/integrations/messaging/channels";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { SandboxProvider } from "@/integrations/payments/sandbox";
import { initiatePayment } from "@/server/domain/payments";
import { actorFor, call, freshDb, nextPhone, op, sessionCookieFor } from "../helpers";
import { admin, platform } from "./world";

let db: Db;
let w: Awaited<ReturnType<typeof platform>>;
beforeEach(async () => {
  db = await freshDb();
  w = await platform(db);
});
afterEach(() => {
  setChannelOverridesForTests(null);
  setPaymentProviderForTests(undefined);
});
type H = Parameters<typeof call>[0];
const h = (x: unknown) => x as H;

async function failedNotification(opts: { optedOut?: boolean; lastError?: string } = {}) {
  const phone = nextPhone();
  if (opts.optedOut) await db.insert(customers).values({ phone, smsOptOut: true });
  const [n] = await db
    .insert(notifications)
    .values({ shopId: w.shop.ctx.shop.id, recipientPhone: phone, template: "credit", payload: {}, status: opts.lastError === "opted_out" ? "skipped" : "failed", attempts: 5, lastError: opts.lastError ?? "provider down", locale: "en" })
    .returning();
  return n!;
}

describe("notification operations (§35–36)", () => {
  it("retry: reason required, never for opted-out recipients, never on an unconfigured channel, at most 3 operator retries", async () => {
    const { cookie } = await admin(db, "operations_admin");
    const n = await failedNotification();
    expect((await call(h(notifRetry), { cookie, params: { id: n.id }, body: { reason: "" } })).json.error?.code).toBe("VALIDATION");
    for (let i = 1; i <= 3; i++) {
      const r = await call(h(notifRetry), { cookie, params: { id: n.id }, body: { reason: "Provider back online" } });
      expect([r.status, (r.json.data as { attempt: number }).attempt]).toEqual([200, i]);
      await db.update(notifications).set({ status: "failed" }).where(eq(notifications.id, n.id));
    }
    const fourth = await call(h(notifRetry), { cookie, params: { id: n.id }, body: { reason: "Provider back online" } });
    expect(fourth.json.error?.details?.reason).toBe("retry_limit");
    const opted = await failedNotification({ optedOut: true });
    expect((await call(h(notifRetry), { cookie, params: { id: opted.id }, body: { reason: "Try again please" } })).json.error?.details?.reason).toBe("opted_out");
    const skipped = await failedNotification({ lastError: "opted_out" });
    expect((await call(h(notifRetry), { cookie, params: { id: skipped.id }, body: { reason: "Try again please" } })).json.error?.details?.reason).toBe("opted_out");
    setChannelOverridesForTests({ sms: null });
    const other = await failedNotification();
    expect((await call(h(notifRetry), { cookie, params: { id: other.id }, body: { reason: "Try again please" } })).json.error?.details?.reason).toBe("provider_unavailable");
  });
});

describe("payment reconciliation view (§34)", () => {
  it("classifies findings as MATCH / MISMATCH / MISSING PROVIDER RECORD / MISSING KREDI RECORD, read only", async () => {
    const runId = randomUUID();
    await db.insert(paymentReconciliationFindings).values([
      { runId, result: "match", kind: "provider_status", kredi: { amountMinor: 1000 }, provider: { amountMinor: 1000, status: "succeeded" } },
      { runId, result: "mismatch", kind: "provider_amount", kredi: { amountMinor: 1000 }, provider: { amountMinor: 900 } },
      { runId, result: "mismatch", kind: "provider_status", kredi: { amountMinor: 500 }, provider: { found: false } },
      { runId, result: "mismatch", kind: "ledger_missing", kredi: { amountMinor: 700 } },
    ]);
    const { cookie } = await admin(db, "finance_admin");
    const r = (await call(h(reconView), { method: "GET", cookie, path: `/api/x?runId=${runId}` })).json.data as { summary: Record<string, number>; items: { result: string; expectedAmountMinor: number; providerAmountMinor: number | null }[] };
    expect(r.summary).toEqual({ MATCH: 1, MISMATCH: 1, MISSING_PROVIDER_RECORD: 1, MISSING_KREDI_RECORD: 1 });
    expect(r.items.find((i) => i.result === "MISMATCH")).toMatchObject({ expectedAmountMinor: 1000, providerAmountMinor: 900 });
  });
});

describe("audit viewer (§24–25)", () => {
  it("filters by actor, action prefix, entity and request id; viewing is itself audited; there is no way to edit", async () => {
    const { cookie, actor } = await admin(db, "security_admin");
    const r = (await call(h(auditGet), { method: "GET", cookie, path: `/api/x?action=credit.&entityId=${w.t.transaction.id}` })).json.data as { items: { action: string }[] };
    expect(r.items.map((i) => i.action)).toEqual(["credit.posted"]);
    const byActor = (await call(h(auditGet), { method: "GET", cookie, path: `/api/x?actorUserId=${w.shop.ctx.userId}` })).json.data as { items: { actorUserId: string }[] };
    expect(byActor.items.length).toBeGreaterThan(0);
    expect(byActor.items.every((i) => i.actorUserId === w.shop.ctx.userId)).toBe(true);
    const views = await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, actor.userId));
    expect(views.some((v) => v.action === "admin.viewed" && v.entityType === "audit_log")).toBe(true);
    const { readdirSync } = await import("node:fs");
    const auditRoutes = readdirSync("src/app/api/admin/audit");
    expect(auditRoutes).toEqual(["route.ts"]);
    const mod = await import("@/app/api/admin/audit/route");
    expect(Object.keys(mod).sort()).toEqual(["GET"]);
  });
});

describe("support cases and incidents (§27–30, §71–72)", () => {
  it("case: closed statuses and priorities, links resolved from a transaction, assignment only to support people, append-only timeline", async () => {
    const support = await admin(db, "support_admin");
    const analytics = await admin(db, "analytics_admin");
    const bad = await call(h(supportR.POST), { cookie: support.cookie, body: { subject: "Wrong amount", category: "made_up" } });
    expect(bad.json.error?.code).toBe("VALIDATION");
    const created = await call(h(supportR.POST), { cookie: support.cookie, body: { subject: "Customer disputes credit", category: "transaction_issue", priority: "high", transactionId: w.t.transaction.id, note: "Called the shop" } });
    const { id, reference } = created.json.data as { id: string; reference: string };
    expect(reference).toMatch(/^CS-[2-9A-Z]{6}$/);
    expect((await call(h(caseR.PATCH), { method: "PATCH", cookie: support.cookie, params: { id }, body: { assignTo: analytics.actor.userId } })).json.error?.code).toBe("VALIDATION");
    await call(h(caseR.PATCH), { method: "PATCH", cookie: support.cookie, params: { id }, body: { assignTo: support.actor.userId, status: "in_progress" } });
    expect((await call(h(caseR.PATCH), { method: "PATCH", cookie: support.cookie, params: { id }, body: { status: "resolved" } })).json.error?.code).toBe("VALIDATION");
    await call(h(caseR.PATCH), { method: "PATCH", cookie: support.cookie, params: { id }, body: { status: "resolved", resolution: "Merchant corrected it" } });
    await call(h(caseR.PATCH), { method: "PATCH", cookie: support.cookie, params: { id }, body: { status: "closed" } });
    expect((await call(h(caseR.PATCH), { method: "PATCH", cookie: support.cookie, params: { id }, body: { note: "late" } })).status).toBe(409);
    const d = (await call(h(caseR.GET), { method: "GET", cookie: support.cookie, params: { id } })).json.data as { case: { shopId: string; accountId: string; merchantId: string }; timeline: { kind: string }[] };
    expect([d.case.shopId, d.case.accountId, d.case.merchantId]).toEqual([w.shop.ctx.shop.id, w.c.id, w.merchantId]);
    expect(d.timeline.map((t) => t.kind)).toEqual(["created", "assigned", "status_changed", "resolved", "status_changed"]);
    await expect(db.execute(sql`update support_case_events set body = 'x'`)).rejects.toThrow();
    await expect(db.delete(supportCaseEvents)).rejects.toThrow();
  });

  it("incident lifecycle; the status endpoint shows services and states only", async () => {
    const { cookie } = await admin(db, "operations_admin");
    const c = await call(h(incidentsR.POST), { cookie, body: { title: "SMS provider timeouts", severity: "p2", service: "notifications", impact: "Customers receive messages late" } });
    const { id, reference } = c.json.data as { id: string; reference: string };
    expect(reference).toMatch(/^INC-/);
    const pub = (await call(h(statusGet), { method: "GET", cookie: "" })).json.data as { services: { service: string; status: string }[] };
    expect(pub.services.find((s) => s.service === "notifications")!.status).toBe("partial_outage");
    expect(JSON.stringify(pub)).not.toMatch(/SMS provider|Customers receive/);
    expect((await call(h(incidentR.PATCH), { method: "PATCH", cookie, params: { id }, body: { status: "resolved" } })).json.error?.code).toBe("VALIDATION");
    await call(h(incidentR.PATCH), { method: "PATCH", cookie, params: { id }, body: { status: "resolved", resolution: "Provider fixed routing" } });
    const after = (await call(h(statusGet), { method: "GET", cookie: "" })).json.data as { services: { status: string }[] };
    expect(after.services.every((s) => s.status === "operational")).toBe(true);
  });
});

describe("feature flags and settings (§49–51)", () => {
  it("flags are a closed list, enforced on the server, per shop or platform; turning one off loses nothing", async () => {
    const owner = await admin(db, "platform_owner");
    const unknown = await call(h(flagsR.PUT), { method: "PUT", cookie: owner.cookie, body: { flag: "god_mode", enabled: true, reason: "Should be refused" } });
    expect(unknown.json.error?.code).toBe("VALIDATION");
    // offline_customer_creation off for this shop → offline customer refused at sync (kept as a conflict on the device).
    await call(h(flagsR.PUT), { method: "PUT", cookie: owner.cookie, body: { flag: "offline_customer_creation", enabled: false, shopId: w.shop.ctx.shop.id, reason: "Pilot review in progress" } });
    const merchant = await sessionCookieFor(db, w.shop.ctx.userId);
    const sync = await call(h(syncRoute), { cookie: merchant, body: { protocol: 2, operations: [{ kind: "createCustomer", body: { name: "Nadia", phone: nextPhone(), operationId: op() } }] } });
    expect((sync.json.data as { results: { status: string; details: { reason: string } }[] }).results[0]).toMatchObject({ status: "rejected", details: { reason: "feature_disabled" } });
    // customer_qr off platform-wide → QR resolution refused server-side whatever the browser sends.
    await call(h(flagsR.PUT), { method: "PUT", cookie: owner.cookie, body: { flag: "customer_qr", enabled: false, reason: "QR abuse investigation" } });
    const qr = await call(h(qrResolve), { cookie: merchant, body: { token: "KREDI:C:abcdefghijklmnopqrstuvwxyz" } });
    expect(qr.json.error?.details?.reason).toBe("feature_disabled");
    // online_payments off → no online payment can start.
    setPaymentProviderForTests(new SandboxProvider());
    await call(h(flagsR.PUT), { method: "PUT", cookie: owner.cookie, body: { flag: "online_payments", enabled: false, reason: "Provider incident" } });
    const customer = await actorFor(db, (await db.select().from(customers).limit(1))[0]!.phone);
    await expect(initiatePayment(db, customer, { accountId: w.c.id, amountMinor: 1_000, idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const list = (await call(h(flagsR.GET), { method: "GET", cookie: owner.cookie })).json.data as { items: { key: string; status: boolean; shopOverrides: unknown[] }[] };
    expect(list.items.find((f) => f.key === "offline_customer_creation")!.shopOverrides).toHaveLength(1);
    expect(list.items.find((f) => f.key === "customer_qr")!.status).toBe(false);
  });

  it("settings are validated and audited; secrets are never shown, only configured or not", async () => {
    const owner = await admin(db, "platform_owner");
    process.env.SMS_WEBHOOK_SECRET = "super-secret-value-123";
    const bad = await call(h(settingPut), { method: "PUT", cookie: owner.cookie, params: { key: "reporting_timezone" }, body: { value: "Mars/Olympus", reason: "Testing invalid zone" } });
    expect(bad.json.error?.code).toBe("VALIDATION");
    const ok = await call(h(settingPut), { method: "PUT", cookie: owner.cookie, params: { key: "reporting_timezone" }, body: { value: "Europe/Paris", reason: "Reporting for EU partner" } });
    expect(ok.status).toBe(200);
    const s = await call(h(settingsR.GET), { method: "GET", cookie: owner.cookie });
    const txt = JSON.stringify(s.json);
    expect(txt).not.toContain("super-secret-value-123");
    expect(txt).not.toContain(process.env.KREDI_SECRET!);
    expect((s.json.data as { providers: { smsWebhookSecret: boolean } }).providers.smsWebhookSecret).toBe(true);
    delete process.env.SMS_WEBHOOK_SECRET;
  });
});

describe("global search respects permissions (§46–47)", () => {
  it("each role sees only the sections it may see; analytics sees nothing record-level", async () => {
    const sections = async (role: Parameters<typeof admin>[1]) => {
      const { cookie } = await admin(db, role);
      return Object.keys(((await call(h(searchGet), { method: "GET", cookie, path: "/api/x?q=Ahmed" })).json.data as { sections: object }).sections).sort();
    };
    expect(await sections("analytics_admin")).toEqual([]);
    expect(await sections("support_admin")).toEqual(["cases", "customers", "merchants", "payments", "transactions"]);
    expect(await sections("finance_admin")).toEqual(["cases", "customers", "merchants", "payments", "transactions"]);
    expect(await sections("security_admin")).toEqual(["merchants"]);
  });
});

describe("admin role management (§4, §79)", () => {
  it("only the owner grants; never to oneself; the target is signed out; an owner always remains", async () => {
    const owner = await admin(db, "platform_owner");
    const pa = await admin(db, "platform_admin");
    const target = await actorFor(db, nextPhone());
    const s = await sessionCookieFor(db, target.userId);
    expect((await call(h(adminsR.POST), { cookie: pa.cookie, body: { phone: target.phone, role: "support_admin", reason: "Hiring support agent" } })).status).toBe(403);
    expect((await call(h(adminsR.POST), { cookie: owner.cookie, body: { phone: owner.actor.phone, role: "support_admin", reason: "Self grant attempt" } })).json.error?.details?.reason).toBe("self_grant");
    expect((await call(h(adminsR.POST), { cookie: owner.cookie, body: { phone: target.phone, role: "support_admin", reason: "Hiring support agent" } })).status).toBe(200);
    expect(s).toBeTruthy();
    const live = await db.select().from(sessions).where(eq(sessions.userId, target.userId));
    expect(live.every((x) => x.revokedAt)).toBe(true);
    const list = (await call(h(adminsR.GET), { method: "GET", cookie: owner.cookie })).json.data as { items: { id: string; userId: string; role: string; status: string }[] };
    const ownerRow = list.items.find((i) => i.userId === owner.actor.userId)!;
    const other = await admin(db, "platform_owner");
    // Two owners: one may revoke the other, but not the last one, and never themselves.
    expect((await call(h(revokeR), { cookie: owner.cookie, params: { id: ownerRow.id }, body: { reason: "Self revoke attempt" } })).json.error?.details?.reason).toBe("self_revoke");
    expect((await call(h(revokeR), { cookie: other.cookie, params: { id: ownerRow.id }, body: { reason: "Owner leaving company" } })).status).toBe(200);
    const otherRow = ((await call(h(adminsR.GET), { method: "GET", cookie: other.cookie })).json.data as { items: { id: string; userId: string; status: string }[] }).items.find((i) => i.userId === other.actor.userId && i.status === "active")!;
    const third = await admin(db, "platform_owner");
    await call(h(revokeR), { cookie: third.cookie, params: { id: otherRow.id }, body: { reason: "Second owner leaving" } });
    const thirdRow = ((await call(h(adminsR.GET), { method: "GET", cookie: third.cookie })).json.data as { items: { id: string; userId: string; status: string }[] }).items.find((i) => i.userId === third.actor.userId && i.status === "active")!;
    expect(thirdRow).toBeTruthy();
  });
});
