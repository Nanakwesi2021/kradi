import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs } from "@/server/db/schema";
import { ADMIN_ROLES, adminCan, type AdminPermission, type AdminRole } from "@/server/admin/rbac";
import { call, freshDb, sessionCookieFor } from "../helpers";
import { admin, platform } from "./world";

import * as merchantsR from "@/app/api/admin/merchants/route";
import * as merchantStatusR from "@/app/api/admin/merchants/[id]/status/route";
import * as shopStatusR from "@/app/api/admin/shops/[id]/status/route";
import * as staffStatusR from "@/app/api/admin/staff/[id]/status/route";
import * as customersR from "@/app/api/admin/customers/route";
import * as customerR from "@/app/api/admin/customers/[id]/route";
import * as txR from "@/app/api/admin/transactions/route";
import * as txOneR from "@/app/api/admin/transactions/[ref]/route";
import * as corrR from "@/app/api/admin/transactions/[ref]/corrections/route";
import * as paymentsR from "@/app/api/admin/payments/route";
import * as payReconR from "@/app/api/admin/payments/reconcile/route";
import * as ledgerReconR from "@/app/api/admin/reconcile/route";
import * as notesR from "@/app/api/admin/notifications/route";
import * as syncR from "@/app/api/admin/sync/route";
import * as auditR from "@/app/api/admin/audit/route";
import * as securityR from "@/app/api/admin/security/route";
import * as reportR from "@/app/api/admin/reports/[kind]/route";
import * as exportsR from "@/app/api/admin/exports/route";
import * as settingR from "@/app/api/admin/settings/[key]/route";
import * as settingsR from "@/app/api/admin/settings/route";
import * as flagsR from "@/app/api/admin/flags/route";
import * as adminsR from "@/app/api/admin/admins/route";
import * as supportR from "@/app/api/admin/support/route";
import * as incidentsR from "@/app/api/admin/incidents/route";
import * as healthR from "@/app/api/admin/health/route";
import * as dashR from "@/app/api/admin/dashboard/route";

type H = Parameters<typeof call>[0];
interface Case {
  name: string;
  permission: AdminPermission;
  run: (cookie: string) => ReturnType<typeof call>;
}

let db: Db;
let w: Awaited<ReturnType<typeof platform>>;
beforeEach(async () => {
  db = await freshDb();
  w = await platform(db);
});

function cases(): Case[] {
  const get = (h: unknown, path = "/api/x", params?: Record<string, string>) => (cookie: string) => call(h as H, { method: "GET", cookie, path, params });
  const post = (h: unknown, body: unknown, params?: Record<string, string>, method = "POST") => (cookie: string) => call(h as H, { method, cookie, body, params });
  return [
    { name: "dashboard", permission: "dashboard.view", run: get(dashR.GET) },
    { name: "health", permission: "health.view", run: get(healthR.GET) },
    { name: "merchant search", permission: "merchant.view", run: get(merchantsR.GET, "/api/admin/merchants?q=Atlas") },
    { name: "merchant suspend", permission: "merchant.suspend", run: post(merchantStatusR.POST, { status: "suspended", reason: "matrix test reason", confirm: true }, { id: w.merchantId }) },
    { name: "shop suspend", permission: "shop.suspend", run: post(shopStatusR.POST, { status: "suspended", reason: "matrix test reason", confirm: true }, { id: w.shop.ctx.shop.id }) },
    { name: "staff disable", permission: "staff.manage", run: post(staffStatusR.POST, { status: "suspended", reason: "matrix test reason", confirm: true }, { id: w.staffId }) },
    { name: "customer search", permission: "customer.view", run: get(customersR.GET, "/api/admin/customers?q=Ahmed") },
    { name: "customer detail", permission: "customer.view", run: get(customerR.GET, "/api/x", { id: w.c.id }) },
    { name: "transaction search", permission: "transaction.view", run: get(txR.GET) },
    { name: "transaction detail", permission: "transaction.view", run: get(txOneR.GET, "/api/x", { ref: w.t.transaction.id }) },
    { name: "correction request", permission: "transaction.correct.request", run: post(corrR.POST, { kind: "duplicate", reason: "matrix test reason" }, { ref: w.t.transaction.id }) },
    { name: "payments", permission: "payment.view", run: get(paymentsR.GET) },
    { name: "payment reconciliation", permission: "payment.reconcile", run: post(payReconR.POST, undefined) },
    { name: "ledger reconciliation", permission: "ledger.reconcile", run: post(ledgerReconR.POST, {}) },
    { name: "notifications", permission: "notification.view", run: get(notesR.GET) },
    { name: "sync operations", permission: "sync.view", run: get(syncR.GET) },
    { name: "audit search", permission: "audit.view", run: get(auditR.GET) },
    { name: "security events", permission: "security.view", run: get(securityR.GET) },
    { name: "report", permission: "report.view", run: get(reportR.GET, "/api/x", { kind: "transaction_volume" }) },
    { name: "aggregate export", permission: "report.export", run: post(exportsR.POST, { kind: "report:transaction_volume", filters: {} }) },
    { name: "personal-data export", permission: "report.export_pii", run: post(exportsR.POST, { kind: "customers", filters: {} }) },
    { name: "settings view", permission: "configuration.view", run: get(settingsR.GET) },
    { name: "settings change", permission: "configuration.update", run: post(settingR.PUT, { value: "Africa/Casablanca", reason: "matrix test reason" }, { key: "reporting_timezone" }, "PUT") },
    { name: "feature flag", permission: "flags.update", run: post(flagsR.PUT, { flag: "customer_qr", enabled: true, reason: "matrix test reason" }, undefined, "PUT") },
    { name: "grant admin role", permission: "admin.manage", run: post(adminsR.POST, { phone: "+212600000001", role: "support_admin", reason: "matrix test reason" }) },
    { name: "support list", permission: "support.view", run: get(supportR.GET) },
    { name: "support create", permission: "support.manage", run: post(supportR.POST, { subject: "Matrix case", category: "other" }) },
    { name: "incidents", permission: "incident.view", run: get(incidentsR.GET) },
  ];
}

describe("security test matrix: every role × every sensitive admin API (§62–66)", () => {
  for (const role of ADMIN_ROLES) {
    it(`${role}: allowed exactly what its permissions say, denied the rest (and denials are audited)`, async () => {
      const { cookie, actor } = await admin(db, role);
      const wrong: string[] = [];
      let denials = 0;
      for (const c of cases()) {
        const r = await c.run(cookie);
        const allowed = adminCan(role as AdminRole, c.permission);
        const denied = r.status === 403 && r.json.error?.details?.reason === "admin_permission";
        if (allowed && r.status === 403) wrong.push(`${c.name}: expected allowed, got 403 ${JSON.stringify(r.json.error)}`);
        if (!allowed && !denied) wrong.push(`${c.name}: expected 403 admin_permission, got ${r.status} ${JSON.stringify(r.json.error ?? "")}`);
        if (!allowed) denials += 1;
      }
      expect(wrong).toEqual([]);
      const audited = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "admin.denied"), eq(auditLogs.actorUserId, actor.userId)));
      // Mutations and sensitive reads audit their refusals (list reads refuse without a write).
      if (denials > 0) expect(audited.length).toBeGreaterThan(0);
      expect(audited.length).toBeLessThanOrEqual(denials);
      expect(audited.every((a) => (a.metadata as { role: string }).role === role)).toBe(true);
    });
  }

  it("merchants, staff and customers get nothing from any admin API; anonymous callers are not authenticated", async () => {
    const merchantCookie = await sessionCookieFor(db, w.shop.ctx.userId);
    for (const c of cases()) {
      const r = await c.run(merchantCookie);
      expect([c.name, r.status, r.json.error?.details?.reason]).toEqual([c.name, 403, "admin_only"]);
      const anon = await c.run("");
      expect([c.name, anon.status]).toEqual([c.name, 401]);
    }
  });
});
