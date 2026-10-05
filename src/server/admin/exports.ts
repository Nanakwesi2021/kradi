import "server-only";
import { and, asc, desc, eq, gt, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { after } from "next/server";
import type { Db } from "../db/client";
import { customerAccounts, customers, exportJobs, ledgerTransactions, shops } from "../db/schema";
import { AppError } from "../errors";
import { log } from "../log";
import type { Actor } from "../auth/context";
import { REPORTS, reportRows, reportScope, type ReportFilters, type ReportKind } from "../reporting";
import { adminAudit, authorizeAdmin, requireAdminPermission } from "./core";
import { getSetting } from "./settings";
import { accountRef, merchantRef } from "./util";

/**
 * Exports (Phase 7 §41–43). Always a job: requested → processing → ready
 * (or failed), downloaded by the person who asked, expiring after 24 h.
 * The browser never builds a file and never holds more than one page.
 *
 * Kinds and what they may contain
 *   report:<kind>   aggregates only                         report.export
 *   transactions    ledger rows with merchant/shop/customer references; names and
 *                   phone numbers only with personal data      report.export (+ report.export_pii)
 *   customers       customer list with balances (personal data by nature)  report.export_pii
 *
 * CSV, UTF-8 with BOM added on download (opens in Excel). Cells starting with = + - @ are
 * prefixed so a spreadsheet never runs them as formulas. Amounts in MAD.
 */
export const EXPORT_TTL_MS = 24 * 3_600_000;
export const EXPORT_KINDS = ["transactions", "customers", ...REPORTS.map((r) => `report:${r}` as const)] as const;
type ExportKind = (typeof EXPORT_KINDS)[number];

export interface ExportRequest {
  kind: string;
  filters: ReportFilters & { type?: string; source?: string };
  includePersonalData?: boolean;
}

export async function requestExport(db: Db, actor: Actor, input: ExportRequest) {
  if (!(EXPORT_KINDS as readonly string[]).includes(input.kind)) throw new AppError("VALIDATION", { fields: { kind: "kind" } });
  const kind = input.kind as ExportKind;
  const pii = kind === "customers" || Boolean(input.includePersonalData && kind === "transactions");
  const admin = await authorizeAdmin(db, actor, pii ? "report.export_pii" : "report.export", { entityType: "export", entityId: kind, shopId: input.filters.shopId ?? null });
  if (pii) requireAdminPermission(actor, "report.export");
  // Validate the scope now (unknown shop, bad dates) so the job cannot fail on it later.
  await reportScope(db, input.filters);
  const filters = Object.fromEntries(Object.entries(input.filters).filter(([, v]) => typeof v === "string" && v.length > 0 && v.length < 80));
  const [job] = await db
    .insert(exportJobs)
    .values({ kind, filters, includesPersonalData: pii, requestedBy: admin.userId, expiresAt: new Date(Date.now() + EXPORT_TTL_MS) })
    .returning({ id: exportJobs.id, status: exportJobs.status });
  await adminAudit(db, admin, {
    action: "admin.export_requested",
    permission: pii ? "report.export_pii" : "report.export",
    entityType: "export",
    entityId: job!.id,
    shopId: (filters.shopId as string | undefined) ?? null,
    metadata: { kind, filters, includesPersonalData: pii },
  });
  try {
    after(() => processExportJobs(db).catch((e) => log.error("export.worker_failed", { error: e })));
  } catch {
    // Outside a request (tests, scripts): the caller runs processExportJobs.
  }
  return job!;
}

export async function listMyExports(db: Db, actor: Actor) {
  requireAdminPermission(actor, "report.export");
  await db.update(exportJobs).set({ status: "expired", content: null }).where(and(lt(exportJobs.expiresAt, new Date()), inArray(exportJobs.status, ["ready", "requested", "processing", "failed"])));
  return db
    .select({ id: exportJobs.id, kind: exportJobs.kind, filters: exportJobs.filters, status: exportJobs.status, includesPersonalData: exportJobs.includesPersonalData, rowCount: exportJobs.rowCount, error: exportJobs.error, createdAt: exportJobs.createdAt, finishedAt: exportJobs.finishedAt, expiresAt: exportJobs.expiresAt, downloads: exportJobs.downloads })
    .from(exportJobs)
    .where(eq(exportJobs.requestedBy, actor.userId))
    .orderBy(desc(exportJobs.createdAt))
    .limit(20);
}

/** Only the requester downloads, only while ready, and each download is audited. */
export async function downloadExport(db: Db, actor: Actor, id: string) {
  const [job] = await db.select().from(exportJobs).where(eq(exportJobs.id, id));
  const admin = await authorizeAdmin(db, actor, job?.includesPersonalData ? "report.export_pii" : "report.export", { entityType: "export", entityId: id });
  if (!job || job.requestedBy !== admin.userId) throw new AppError("NOT_FOUND");
  if (job.status !== "ready" || !job.content || job.expiresAt.getTime() < Date.now()) throw new AppError("CONFLICT", { reason: job.status });
  await db.update(exportJobs).set({ downloads: sql`${exportJobs.downloads} + 1` }).where(eq(exportJobs.id, id));
  await adminAudit(db, admin, { action: "admin.export_downloaded", permission: job.includesPersonalData ? "report.export_pii" : "report.export", entityType: "export", entityId: id, metadata: { kind: job.kind, rows: job.rowCount, includesPersonalData: job.includesPersonalData } });
  // UTF-8 byte order mark added here, not stored: some drivers drop a leading BOM from text values.
  return { filename: `kredi-${job.kind.replace(":", "-")}-${job.createdAt.toISOString().slice(0, 10)}.csv`, content: `\uFEFF${job.content}` };
}

// ---------------------------------------------------------------- worker

export async function processExportJobs(db: Db, limit = 3) {
  const jobs = await db.select().from(exportJobs).where(eq(exportJobs.status, "requested")).orderBy(asc(exportJobs.createdAt)).limit(limit);
  for (const j of jobs) {
    const claimed = await db.update(exportJobs).set({ status: "processing", startedAt: new Date() }).where(and(eq(exportJobs.id, j.id), eq(exportJobs.status, "requested"))).returning({ id: exportJobs.id });
    if (!claimed.length) continue;
    try {
      const maxRows = await getSetting(db, "export_max_rows");
      const { header, rows } = await buildRows(db, j.kind as ExportKind, j.filters as ExportRequest["filters"], j.includesPersonalData, maxRows);
      const content = `${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
      await db.update(exportJobs).set({ status: "ready", content, rowCount: rows.length, finishedAt: new Date() }).where(eq(exportJobs.id, j.id));
    } catch (e) {
      const code = e instanceof AppError ? `${e.code}${e.details?.reason ? `:${e.details.reason}` : ""}` : "INTERNAL";
      log.error("export.failed", { jobId: j.id, kind: j.kind, error: e });
      await db.update(exportJobs).set({ status: "failed", error: code, finishedAt: new Date() }).where(eq(exportJobs.id, j.id));
    }
  }
  return jobs.length;
}

/**
 * Recovery (Phase 16 §21): a job left in `processing` by a process that died
 * is closed as failed ("worker_lost") after 30 minutes, so the requester sees
 * the outcome and can ask again. Never re-run silently (the export is audited).
 */
export async function failStaleExportJobs(db: Db): Promise<number> {
  const rows = await db
    .update(exportJobs)
    .set({ status: "failed", error: "worker_lost", finishedAt: new Date() })
    .where(and(eq(exportJobs.status, "processing"), lt(exportJobs.startedAt, new Date(Date.now() - 30 * 60_000))))
    .returning({ id: exportJobs.id });
  return rows.length;
}

/** CSV cell: quoted when needed; formula-looking text neutralised (CSV injection). */
export function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const mad = (minor: number | string | null) => (minor === null ? "" : (Number(minor) / 100).toFixed(2));

async function buildRows(db: Db, kind: ExportKind, f: ExportRequest["filters"], pii: boolean, maxRows: number): Promise<{ header: string[]; rows: unknown[][] }> {
  if (kind.startsWith("report:")) {
    const scope = await reportScope(db, f);
    const r = await reportRows(db, kind.slice(7) as ReportKind, scope, f);
    const header = r.columns.map((c) => c.replace(/_minor$/, "_mad"));
    const rows = r.rows.map((row) => r.columns.map((c) => (c.endsWith("_minor") ? mad(row[c] as number) : row[c])));
    rows.push(r.columns.map((c, i) => (i === 0 ? "TOTAL" : c in r.totals ? (c.endsWith("_minor") ? mad(r.totals[c]!) : r.totals[c]) : "")));
    return { header: [...header, `timezone=${scope.timezone}`], rows };
  }
  const scope = await reportScope(db, f);
  const out: unknown[][] = [];
  if (kind === "transactions") {
    const header = ["reference", "created_at", "merchant", "shop", "customer", ...(pii ? ["customer_name", "customer_phone"] : []), "type", "amount_mad", "currency", "source"];
    let cursor: { at: Date; id: string } | null = null;
    for (;;) {
      const conds: SQL[] = [gte(ledgerTransactions.createdAt, scope.start), lt(ledgerTransactions.createdAt, scope.end)];
      if (scope.shopId) conds.push(eq(ledgerTransactions.shopId, scope.shopId));
      else if (scope.merchantId) conds.push(eq(shops.merchantId, scope.merchantId));
      if (f.type && ["credit", "payment", "reversal"].includes(f.type)) conds.push(eq(ledgerTransactions.type, f.type as "credit"));
      if (cursor) conds.push(or(gt(ledgerTransactions.createdAt, cursor.at), and(eq(ledgerTransactions.createdAt, cursor.at), gt(ledgerTransactions.id, cursor.id)))!);
      const batch = await db
        .select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference, createdAt: ledgerTransactions.createdAt, merchantId: shops.merchantId, shop: shops.name, accountId: ledgerTransactions.accountId, name: customerAccounts.displayName, phone: customers.phone, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, currency: ledgerTransactions.currency, source: ledgerTransactions.source })
        .from(ledgerTransactions)
        .innerJoin(shops, eq(shops.id, ledgerTransactions.shopId))
        .innerJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
        .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
        .where(and(...conds))
        .orderBy(asc(ledgerTransactions.createdAt), asc(ledgerTransactions.id))
        .limit(5_000);
      for (const r of batch) out.push([r.reference, r.createdAt.toISOString(), merchantRef(r.merchantId), r.shop, accountRef(r.accountId), ...(pii ? [r.name, r.phone] : []), r.type, mad(r.amountMinor), r.currency, r.source]);
      if (out.length > maxRows) throw new AppError("VALIDATION", { reason: "too_many_rows" });
      if (batch.length < 5_000) break;
      cursor = { at: batch[batch.length - 1]!.createdAt, id: batch[batch.length - 1]!.id };
    }
    return { header, rows: out };
  }
  // customers (personal data)
  const header = ["customer", "name", "phone", "merchant", "shop", "balance_mad", "credit_limit_mad", "status", "created_at"];
  let after: string | null = null;
  for (;;) {
    const conds: SQL[] = [];
    if (scope.shopId) conds.push(eq(customerAccounts.shopId, scope.shopId));
    else if (scope.merchantId) conds.push(eq(shops.merchantId, scope.merchantId));
    if (after) conds.push(gt(customerAccounts.id, after));
    const batch = await db
      .select({ id: customerAccounts.id, name: customerAccounts.displayName, phone: customers.phone, merchantId: shops.merchantId, shop: shops.name, balance: customerAccounts.balanceMinor, limit: customerAccounts.creditLimitMinor, status: customerAccounts.status, createdAt: customerAccounts.createdAt })
      .from(customerAccounts)
      .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
      .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(customerAccounts.id))
      .limit(5_000);
    for (const r of batch) out.push([accountRef(r.id), r.name, r.phone, merchantRef(r.merchantId), r.shop, mad(r.balance), mad(r.limit), r.status, r.createdAt.toISOString()]);
    if (out.length > maxRows) throw new AppError("VALIDATION", { reason: "too_many_rows" });
    if (batch.length < 5_000) break;
    after = batch[batch.length - 1]!.id;
  }
  return { header, rows: out };
}
