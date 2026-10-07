import "server-only";
import { eq } from "drizzle-orm";
import { LOCALES, DEFAULT_LOCALE } from "@/i18n/config";
import type { Db, Executor } from "../db/client";
import { platformSettings } from "../db/schema";
import { AppError } from "../errors";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { configuredChannels } from "@/integrations/messaging/channels";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import type { Actor } from "../auth/context";
import { AI_MODELS, AI_TOOLS } from "../intelligence/ai/catalog";

/**
 * Platform settings (Phase 7 §49). Only settings the code actually reads are
 * listed; each has a type check and a default. Secrets (provider keys,
 * webhook secrets, KREDI_SECRET) are never settings: they live in the
 * environment and are shown only as CONFIGURED / NOT CONFIGURED.
 */
export const SETTINGS = {
  reporting_timezone: {
    default: "Africa/Casablanca",
    valid: (v: unknown) => typeof v === "string" && isTimezone(v),
  },
  export_max_rows: {
    default: 100_000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1_000 && (v as number) <= 1_000_000,
  },
  alert_sync_large_queue: {
    default: 200,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 10 && (v as number) <= 100_000,
  },
  alert_sync_oldest_pending_hours: {
    default: 24,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 720,
  },
  // ---- Phase 12 intelligence and AI controls (§42, §53). Whether each capability is on is a feature flag.
  /** Merchant home: how many insights are shown at most. */
  insights_max_visible: {
    default: 4,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 8,
  },
  /** Assistant questions per shop per day (deterministic answers included). */
  ai_daily_requests_per_shop: {
    default: 60,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 2_000,
  },
  /** Platform-wide ceiling on estimated model spend per UTC day, in micro-USD. Over it: deterministic fallback only. */
  ai_daily_budget_micros: {
    default: 5_000_000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000_000,
  },
  ai_model: {
    default: "claude-haiku-4-5-20251001",
    valid: (v: unknown) => typeof v === "string" && (AI_MODELS as readonly string[]).includes(v),
  },
  /** Comma-separated subset of the tool catalogue the assistant may use. */
  ai_allowed_tools: {
    default: AI_TOOLS.join(","),
    valid: (v: unknown) => typeof v === "string" && v.split(",").every((t) => (AI_TOOLS as readonly string[]).includes(t.trim())),
  },
  /** How long AI usage records (metadata only, never prompt text) are kept. */
  /** Phase 18: predictions are derived data; deleted after this many days. */
  intelligence_prediction_retention_days: {
    default: 365,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 30 && (v as number) <= 730,
  },
  ai_usage_retention_days: {
    default: 90,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 7 && (v as number) <= 400,
  },
  /** metadata: tools, decision, tokens, cost. off: counts only (tools lists dropped). */
  ai_logging_level: {
    default: "metadata",
    valid: (v: unknown) => v === "metadata" || v === "minimal",
  },
  // ---- Phase 17 financial controls (§27–§28). Server-side; every change audited by the settings service.
  /** Waiving a reconciliation exception whose |difference| exceeds this needs a second finance admin. */
  finance_waiver_approval_threshold_minor: {
    default: 100_000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000_000,
  },
  /** Manual settlement adjustments above this need a second finance admin (0 = every adjustment). */
  finance_adjustment_approval_threshold_minor: {
    default: 0,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000_000,
  },
  /** Largest manual settlement adjustment accepted at all. */
  finance_adjustment_max_minor: {
    default: 5_000_000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000_000,
  },
  /** A verified payment without a settlement item after this many days raises delayed_settlement. */
  finance_settlement_expected_days: {
    default: 3,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 30,
  },
  /** Fee difference (provider vs schedule) tolerated per item before fee_mismatch, in minor units. */
  finance_fee_tolerance_minor: {
    default: 0,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000,
  },
  // ---- Phase 20 commerce: platform defaults and ceilings. An organization or shop may set a
  // stricter value in commerce_settings, never a looser one (src/server/commerce/config.ts).
  /** Commerce features included when a merchant has no subscription (Phase 10 collection is not built). Comma list. */
  commerce_implicit_plan_features: {
    default: "pos,inventory,crm,cash",
    valid: (v: unknown) => typeof v === "string" && v.split(",").every((f) => f === "" || ["pos", "inventory", "procurement", "crm", "cash", "orders", "automation"].includes(f.trim())),
  },
  /** Largest manual discount a manager may give on one sale, in basis points of the subtotal (ceiling). */
  commerce_max_manual_discount_bp: {
    default: 2000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5000,
  },
  /** Purchase orders at or above this total need a second person's approval (0 = every order). Ceiling for organizations. */
  commerce_po_approval_threshold_minor: {
    default: 500_000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000_000,
  },
  /** Cash session variance (absolute) at or above this needs a manager's review. Ceiling for organizations. */
  commerce_cash_variance_review_minor: {
    default: 5_000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000_000,
  },
  /** Stock count lines whose value difference (at cost) reaches this need a reviewer other than the counter. */
  commerce_count_approval_value_minor: {
    default: 20_000,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000_000,
  },
  /** Enterprise reports: longest date range in days (bounded queries, §53). */
  commerce_report_max_days: {
    default: 92,
    valid: (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 366,
  },
} as const;
export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K]["default"] extends number ? number : string;

function isTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function getSetting<K extends SettingKey>(db: Executor, key: K): Promise<SettingValue<K>> {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, key));
  const v = row?.value;
  return (SETTINGS[key].valid(v) ? v : SETTINGS[key].default) as SettingValue<K>;
}

export async function listSettings(db: Db, actor: Actor) {
  requireAdminPermission(actor, "configuration.view");
  const rows = await db.select().from(platformSettings);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return {
    settings: (Object.keys(SETTINGS) as SettingKey[]).map((key) => {
      const row = byKey.get(key);
      return { key, value: row && SETTINGS[key].valid(row.value) ? row.value : SETTINGS[key].default, default: SETTINGS[key].default, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null };
    }),
    languages: { supported: [...LOCALES], default: DEFAULT_LOCALE },
    // Status only: no value, no prefix, no length.
    providers: {
      payments: getPaymentProvider()?.name ?? null,
      messaging: configuredChannels(),
      smsWebhookSecret: Boolean(process.env.SMS_WEBHOOK_SECRET),
      cronSecret: Boolean(process.env.KREDI_CRON_SECRET),
      database: process.env.DATABASE_URL ? "postgresql" : "embedded_pglite",
    },
  };
}

export async function updateSetting(db: Db, actor: Actor, key: string, value: unknown, reasonRaw: string) {
  const admin = await authorizeAdmin(db, actor, "configuration.update", { entityType: "setting", entityId: key });
  const reason = requireReason(reasonRaw);
  if (!(key in SETTINGS)) throw new AppError("VALIDATION", { fields: { key: "unknown" } });
  const k = key as SettingKey;
  if (!SETTINGS[k].valid(value)) throw new AppError("VALIDATION", { fields: { value: "invalid" } });
  const before = await getSetting(db, k);
  await db
    .insert(platformSettings)
    .values({ key: k, value, updatedBy: admin.userId })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedBy: admin.userId, updatedAt: new Date() } });
  await adminAudit(db, admin, { action: "admin.setting_changed", permission: "configuration.update", entityType: "setting", entityId: k, reason, metadata: { from: before, to: value } });
  return { key: k, value };
}
