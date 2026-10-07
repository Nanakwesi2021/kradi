import "server-only";
import { and, eq, isNull, or } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { commerceActivations, commerceSettings, subscriptionPlans, merchantSubscriptions, type CommerceFeature } from "../db/schema";
import { AppError } from "../errors";
import { isEnabled } from "../admin/flags";
import { getSetting } from "../admin/settings";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { desc } from "drizzle-orm";

/**
 * Commerce availability (Phase 20 §59–§60, §97–§99). A commerce feature is usable
 * in a shop only when ALL of these hold:
 *
 *   1. the platform flag is on for the shop (`commerce_os`; enterprise features
 *      also need `commerce_enterprise`): the kill switch;
 *   2. the organization's plan includes it (`subscription_plans.features`, the
 *      existing Phase 10 plan record; no subscription = the implicit plan, whose
 *      list is the platform setting `commerce_implicit_plan_features`);
 *   3. the merchant owner activated it (`commerce_activations`): explicit,
 *      reversible, audited. Deactivating hides the screens and refuses new
 *      operations; every record (sales, movements, orders…) is kept.
 *
 * Permissions are checked separately, per operation, with the existing RBAC.
 */
export const COMMERCE_FEATURES: readonly CommerceFeature[] = ["pos", "inventory", "procurement", "crm", "cash", "orders", "automation"];
/** Features that need the enterprise flag on top of commerce_os. */
const ENTERPRISE: ReadonlySet<CommerceFeature> = new Set(["procurement", "orders", "automation"]);
/** A feature that only makes sense with another one. */
const REQUIRES: Partial<Record<CommerceFeature, CommerceFeature[]>> = { procurement: ["inventory"], orders: ["pos"], cash: ["pos"] };

export async function planFeatures(db: Executor, merchantId: string): Promise<Set<CommerceFeature>> {
  const [sub] = await db
    .select({ features: subscriptionPlans.features, status: merchantSubscriptions.status })
    .from(merchantSubscriptions)
    .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, merchantSubscriptions.planId))
    .where(eq(merchantSubscriptions.merchantId, merchantId))
    .orderBy(desc(merchantSubscriptions.createdAt))
    .limit(1);
  const list = sub ? (Array.isArray(sub.features) ? (sub.features as unknown[]) : []) : (await getSetting(db, "commerce_implicit_plan_features")).split(",").map((s) => s.trim());
  return new Set(list.filter((f): f is CommerceFeature => (COMMERCE_FEATURES as readonly unknown[]).includes(f)));
}

export interface FeatureState {
  feature: CommerceFeature;
  flag: boolean;
  entitled: boolean;
  active: boolean;
  usable: boolean;
  requires: CommerceFeature[];
}

export async function commerceState(db: Executor, merchantId: string, shopId: string): Promise<FeatureState[]> {
  const [base, enterprise, plan, acts] = await Promise.all([
    isEnabled(db, "commerce_os", shopId),
    isEnabled(db, "commerce_enterprise", shopId),
    planFeatures(db, merchantId),
    db.select({ feature: commerceActivations.feature, status: commerceActivations.status }).from(commerceActivations).where(eq(commerceActivations.merchantId, merchantId)),
  ]);
  const active = new Set(acts.filter((a) => a.status === "active").map((a) => a.feature));
  const flagFor = (f: CommerceFeature) => base && (!ENTERPRISE.has(f) || enterprise);
  const first = COMMERCE_FEATURES.map((f) => ({ feature: f, flag: flagFor(f), entitled: plan.has(f), active: active.has(f), requires: REQUIRES[f] ?? [] }));
  const ok = new Map(first.map((s) => [s.feature, s.flag && s.entitled && s.active]));
  return first.map((s) => ({ ...s, usable: ok.get(s.feature)! && s.requires.every((r) => ok.get(r)) }));
}

/** Throws FORBIDDEN (reason feature_not_active) unless the feature is usable in this shop. */
export async function requireFeature(db: Executor, ctx: MerchantContext, feature: CommerceFeature) {
  const s = (await commerceState(db, ctx.shop.merchantId, ctx.shop.id)).find((x) => x.feature === feature)!;
  if (!s.usable) throw new AppError("FORBIDDEN", { reason: "feature_not_active", feature, flag: s.flag, entitled: s.entitled, active: s.active });
}

/** Owner only. Activation and deactivation are both audited; deactivation deletes nothing. */
export async function setFeature(db: Db, ctx: MerchantContext, feature: CommerceFeature, status: "active" | "inactive") {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "shop.settings");
  const state = (await commerceState(db, ctx.shop.merchantId, ctx.shop.id)).find((x) => x.feature === feature);
  if (!state) throw new AppError("VALIDATION", { fields: { feature: "unknown" } });
  if (status === "active" && (!state.flag || !state.entitled)) throw new AppError("FORBIDDEN", { reason: state.flag ? "plan" : "feature_disabled", feature });
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .insert(commerceActivations)
      .values({ merchantId: ctx.shop.merchantId, feature, status, changedBy: ctx.userId, changedAt: now })
      .onConflictDoUpdate({ target: [commerceActivations.merchantId, commerceActivations.feature], set: { status, changedBy: ctx.userId, changedAt: now } });
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.feature_changed", entityType: "merchant", entityId: ctx.shop.merchantId, requestId: ctx.requestId, metadata: { feature, status, previous: state.active ? "active" : "inactive" } });
  });
  return commerceState(db, ctx.shop.merchantId, ctx.shop.id);
}

// ---------------------------------------------------------------- configuration inheritance (§58)

/**
 * Platform → organization → shop. The platform value is a CEILING (or floor for
 * thresholds where stricter means lower): a child value that would loosen a
 * platform control is ignored, never applied. "Stricter" per key:
 */
const KEYS = {
  max_manual_discount_bp: { platform: "commerce_max_manual_discount_bp", stricter: "lower" },
  po_approval_threshold_minor: { platform: "commerce_po_approval_threshold_minor", stricter: "lower" },
  cash_variance_review_minor: { platform: "commerce_cash_variance_review_minor", stricter: "lower" },
  count_approval_value_minor: { platform: "commerce_count_approval_value_minor", stricter: "lower" },
} as const;
export type CommerceSettingKey = keyof typeof KEYS;
export const COMMERCE_SETTING_KEYS = Object.keys(KEYS) as CommerceSettingKey[];

export async function commerceSetting(db: Executor, merchantId: string, shopId: string, key: CommerceSettingKey): Promise<{ value: number; source: "platform" | "organization" | "shop" }> {
  const platform = (await getSetting(db, KEYS[key].platform)) as number;
  const rows = await db
    .select({ shopId: commerceSettings.shopId, value: commerceSettings.value })
    .from(commerceSettings)
    .where(and(eq(commerceSettings.merchantId, merchantId), eq(commerceSettings.key, key), or(isNull(commerceSettings.shopId), eq(commerceSettings.shopId, shopId))));
  let value = platform;
  let source: "platform" | "organization" | "shop" = "platform";
  for (const level of [rows.find((r) => r.shopId === null), rows.find((r) => r.shopId === shopId)]) {
    const v = level?.value;
    if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= value) {
      value = v;
      source = level!.shopId ? "shop" : "organization";
    }
  }
  return { value, source };
}

/** Owner only. Values looser than the platform are refused (not silently clamped). */
export async function setCommerceSetting(db: Db, ctx: MerchantContext, input: { key: CommerceSettingKey; value: number; scope: "organization" | "shop" }) {
  await requirePermission(db, ctx, "shop.settings");
  if (!(input.key in KEYS)) throw new AppError("VALIDATION", { fields: { key: "unknown" } });
  const platform = (await getSetting(db, KEYS[input.key].platform)) as number;
  if (!Number.isSafeInteger(input.value) || input.value < 0 || input.value > platform) throw new AppError("VALIDATION", { fields: { value: "exceeds_platform" }, max: platform });
  const shopId = input.scope === "shop" ? ctx.shop.id : null;
  await db.transaction(async (tx) => {
    const [prev] = await tx
      .select({ id: commerceSettings.id, value: commerceSettings.value })
      .from(commerceSettings)
      .where(and(eq(commerceSettings.merchantId, ctx.shop.merchantId), eq(commerceSettings.key, input.key), shopId ? eq(commerceSettings.shopId, shopId) : isNull(commerceSettings.shopId)))
      .limit(1);
    if (prev) await tx.update(commerceSettings).set({ value: input.value, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(commerceSettings.id, prev.id));
    else await tx.insert(commerceSettings).values({ merchantId: ctx.shop.merchantId, shopId, key: input.key, value: input.value, updatedBy: ctx.userId });
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.setting_changed", entityType: "commerce_setting", entityId: null, requestId: ctx.requestId, metadata: { key: input.key, scope: input.scope, value: input.value, previous: prev?.value ?? null } });
  });
  return commerceSetting(db, ctx.shop.merchantId, ctx.shop.id, input.key);
}
