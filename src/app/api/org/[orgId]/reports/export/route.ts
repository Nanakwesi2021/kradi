import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { hitRateLimit } from "@/server/auth/service";
import { writeAudit } from "@/server/domain/audit";
import { cell } from "@/server/admin/exports";
import { orgContext } from "@/server/org/scope";
import { orgReport, type Period } from "@/server/org/reports";

const PERIODS: Period[] = ["today", "7d", "30d"];

/**
 * CSV of the per-shop report in the caller's scope (§55). Aggregates only:
 * no customer names, phone numbers or transactions. Rate-limited, audited.
 */
export const GET = route({ auth: "user" }, async ({ db, actor, params, req }) => {
  const ctx = await orgContext(db, actor, params.orgId);
  if (await hitRateLimit(db, `org_export:${actor.userId}`, 10, 3_600_000)) throw new AppError("RATE_LIMITED");
  const period = PERIODS.find((p) => p === new URL(req.url).searchParams.get("period")) ?? "7d";
  const r = await orgReport(db, ctx, { period });
  const mad = (m: number) => (m / 100).toFixed(2);
  const lines = [
    ["shop", "region_id", "credits", "credit_mad", "payments", "payments_mad", "reversals", "outstanding_mad", "customers_owing", "active_customers_30d", "active_staff", "open_support_cases"],
    ...r.shops.map((s) => [s.name, s.regionId ?? "", s.credits, mad(s.creditMinor), s.payments, mad(s.paymentsMinor), s.reversals, mad(s.outstandingMinor), s.customersOwing, s.activeCustomers30d, s.activeStaff, s.openSupportCases]),
    ["TOTAL", "", r.totals.credits, mad(r.totals.creditMinor), r.totals.payments, mad(r.totals.paymentsMinor), r.totals.reversals, mad(r.totals.outstandingMinor), r.totals.customersOwing, r.totals.activeCustomers30d, r.totals.activeStaff, r.totals.openSupportCases],
  ];
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "org.report_exported", entityType: "organization", entityId: ctx.merchantId, requestId: actor.requestId, metadata: { merchantId: ctx.merchantId, period, shops: r.shops.length, role: ctx.role } });
  const csv = `﻿${lines.map((l) => l.map((v) => cell(String(v))).join(",")).join("\r\n")}\r\n`;
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="kredi-organization-${period}.csv"`, "Cache-Control": "no-store" } });
});
