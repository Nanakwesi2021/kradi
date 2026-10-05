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
