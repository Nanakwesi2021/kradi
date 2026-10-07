import "server-only";
import type { Db } from "../db/client";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { shopFeatures, type ShopFeatures } from "./features";

/**
 * Merchant health engine (Phase 18 §9). An OPERATIONAL state of a shop for the
 * KREDI success team: is the shop using KREDI, and is anything in the way?
 * It is not a credit score, not an eligibility score and not about the
 * merchant's customers. Admin-only (intelligence.view); never shown to the
 * merchant or anyone outside KREDI; it triggers nothing.
 *
 * Rules (merchant-health/1), applied in order:
 *   DORMANT   shop ≥ 14 days old and no credit/repayment in 30 days
 *   AT_RISK   any risk signal below
 *   HEALTHY   ≥ 5 active customers in 30 days, activity not falling, staff seen within 3 days, no risk signal
 *   STABLE    everything else (including new shops without enough history)
 * Changes are relative (this week vs last week) so a small shop is not judged
 * against a big one.
 */
export const HEALTH_VERSION = "merchant-health/1";
export type HealthState = "HEALTHY" | "STABLE" | "AT_RISK" | "DORMANT";

export type HealthSignal =
  | { code: "no_activity_30d"; days: number | null }
  | { code: "activity_halved"; current: number; previous: number }
  | { code: "no_activity_10d"; days: number }
  | { code: "staff_not_seen"; days: number | null }
  | { code: "sync_refusals"; refused: number }
  | { code: "subscription"; status: string }
  | { code: "digital_payments_failing"; successRate: number }
  | { code: "support_open"; open: number }
  | { code: "new_shop"; ageDays: number }
  | { code: "active_customers"; n: number }
  | { code: "activity_steady_or_growing"; current: number; previous: number };

export interface HealthAssessment {
  shopId: string;
  merchantId: string;
  state: HealthState;
  /** Signals that decided the state (risk first), with their values. */
  signals: HealthSignal[];
  version: string;
  features: ShopFeatures;
}

export function assessHealth(f: ShopFeatures): HealthAssessment {
  const risk: HealthSignal[] = [];
  const base = { shopId: f.shopId, merchantId: f.merchantId, version: HEALTH_VERSION, features: f };
  if (f.shop_age_days_v1 >= 14 && (f.days_since_last_tx_v1 === null || f.days_since_last_tx_v1 >= 30)) {
    return { ...base, state: "DORMANT", signals: [{ code: "no_activity_30d", days: f.days_since_last_tx_v1 }] };
  }
  if (f.tx_prev_7d_v1 >= 10 && f.tx_7d_v1 * 2 <= f.tx_prev_7d_v1) risk.push({ code: "activity_halved", current: f.tx_7d_v1, previous: f.tx_prev_7d_v1 });
  if (f.shop_age_days_v1 >= 14 && f.days_since_last_tx_v1 !== null && f.days_since_last_tx_v1 >= 10) risk.push({ code: "no_activity_10d", days: f.days_since_last_tx_v1 });
  if (f.shop_age_days_v1 >= 7 && (f.days_since_staff_seen_v1 === null || f.days_since_staff_seen_v1 >= 14)) risk.push({ code: "staff_not_seen", days: f.days_since_staff_seen_v1 });
  if (f.sync_refused_14d_v1 >= 3) risk.push({ code: "sync_refusals", refused: f.sync_refused_14d_v1 });
  if (f.subscription_status_v1 && ["past_due", "cancelled", "paused"].includes(f.subscription_status_v1)) risk.push({ code: "subscription", status: f.subscription_status_v1 });
  if (f.digital_payment_success_30d_v1 !== null && f.digital_payment_success_30d_v1 < 0.5) risk.push({ code: "digital_payments_failing", successRate: f.digital_payment_success_30d_v1 });
  if (risk.length) {
    if (f.open_support_cases_v1 > 0) risk.push({ code: "support_open", open: f.open_support_cases_v1 });
    return { ...base, state: "AT_RISK", signals: risk };
  }
  const steady = f.tx_prev_7d_v1 < 10 ? f.tx_7d_v1 >= 5 : f.tx_7d_v1 >= f.tx_prev_7d_v1 * 0.9;
  if (f.active_customers_30d_v1 >= 5 && steady && f.days_since_staff_seen_v1 !== null && f.days_since_staff_seen_v1 <= 3 && f.open_support_cases_v1 === 0) {
    return { ...base, state: "HEALTHY", signals: [{ code: "active_customers", n: f.active_customers_30d_v1 }, { code: "activity_steady_or_growing", current: f.tx_7d_v1, previous: f.tx_prev_7d_v1 }] };
  }
  const notes: HealthSignal[] = [];
  if (f.shop_age_days_v1 < 14) notes.push({ code: "new_shop", ageDays: f.shop_age_days_v1 });
  if (f.open_support_cases_v1 > 0) notes.push({ code: "support_open", open: f.open_support_cases_v1 });
  notes.push({ code: "active_customers", n: f.active_customers_30d_v1 });
  return { ...base, state: "STABLE", signals: notes };
}

export async function assessShops(db: Db, opts: { now?: Date; shopIds?: string[] } = {}) {
  return (await shopFeatures(db, opts)).map(assessHealth);
}

/** Admin overview: counts per state and the shops needing attention first. */
export async function healthOverview(db: Db, actor: Actor, now = new Date()) {
  requireAdminPermission(actor, "intelligence.view");
  const all = await assessShops(db, { now });
  const counts: Record<HealthState, number> = { HEALTHY: 0, STABLE: 0, AT_RISK: 0, DORMANT: 0 };
  for (const a of all) counts[a.state]++;
  const order: Record<HealthState, number> = { AT_RISK: 0, DORMANT: 1, STABLE: 2, HEALTHY: 3 };
  return {
    version: HEALTH_VERSION,
    generatedAt: now.toISOString(),
    dataThrough: now.toISOString(),
    counts,
    items: all
      .filter((a) => a.state === "AT_RISK" || a.state === "DORMANT")
      .sort((a, b) => order[a.state] - order[b.state])
      .slice(0, 100)
      .map(({ features, ...a }) => ({ ...a, customers: features.customers_total_v1 })),
  };
}
