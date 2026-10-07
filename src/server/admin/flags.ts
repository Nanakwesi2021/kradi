import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { featureFlagStates, pilotCohortMemberships, pilotCohorts, shops } from "../db/schema";
import { AppError } from "../errors";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import type { Actor } from "../auth/context";

/**
 * Feature flags (Phase 7 §50, Phase 9 §6). The list is closed: a flag exists only if
 * it is declared here with its description, default and scope, and only if
 * the server enforces it. Nothing is read from the browser. Turning a flag
 * off never deletes data or pending work; it refuses new use with a clear
 * error.
 *
 * IMPORTANT (§6): Feature flags must NEVER be used to bypass authorization,
 * tenant isolation, financial validation, ledger rules, or audit logging.
 */
export const FLAGS = {
  // ---- Phase 20 commerce OS: OFF by default. A merchant also needs the plan entitlement and its own activation.
  commerce_os: {
    description: "Products, inventory, POS sales, returns, cash registers, CRM extensions (src/server/commerce). Shop-scoped. Off: commerce screens disappear; sales history, stock movements and all financial records stay.",
    default: false,
    scope: ["platform", "shop", "cohort"] as const,
  },
  commerce_enterprise: {
    description: "Procurement, orders, transfers between locations, automation and imports (src/server/commerce). Shop-scoped, needs commerce_os.",
    default: false,
    scope: ["platform", "shop", "cohort"] as const,
  },
  // ---- Phase 19 network: OFF by default (ARCHITECTURALLY_READY_NOT_ACTIVATED until a product decision).
  network_connections: {
    description: "Customers connect to a shop through the shop's QR or link, with explicit consent (src/server/network/connections.ts). Shop-scoped.",
    default: false,
    scope: ["platform", "shop"] as const,
  },
  network_directory: {
    description: "Opt-in public shop profiles and the directory search (src/server/network/directory.ts). Platform-wide.",
    default: false,
    scope: ["platform"] as const,
  },
  partner_platform: {
    description: "Partner applications, token exchange and the read-only partner API (src/server/network/partners.ts). Platform-wide.",
    default: false,
    scope: ["platform"] as const,
  },
  // ---- Phase 17 financial infrastructure: OFF by default (ARCHITECTURALLY_READY_NOT_ACTIVATED).
  finance_infrastructure: {
    description:
      "Provider statement import, payment and settlement reconciliation, settlement batches and the clearing journal (src/server/finance). Platform-wide. Sandbox provider only until a real provider is approved; never moves money.",
    default: false,
    scope: ["platform"] as const,
  },
  online_payments: {
    description: "Customers can start an online payment (needs a configured provider). Enforced in initiatePayment.",
    default: true,
    scope: ["platform", "shop", "cohort"] as const,
  },
  customer_qr: {
    description: "Customers can show a single-use QR and merchants can resolve it. Enforced in the QR issue and resolve services.",
    default: true,
    scope: ["platform", "shop", "cohort"] as const,
  },
  offline_customer_creation: {
    description: "Customers created offline are accepted at sync. When off, they come back as a conflict (kept on the device); online creation is unaffected.",
    default: true,
    scope: ["platform", "shop", "cohort"] as const,
  },
  whatsapp_notifications: {
    description: "Enables WhatsApp template notifications alongside SMS.",
    default: false,
    scope: ["platform", "shop", "cohort"] as const,
  },
  advanced_reporting: {
    description: "Enables advanced analytics, cohort retention curves, and financial velocity dashboards.",
    default: true,
    scope: ["platform", "shop", "cohort"] as const,
  },
  pilot_onboarding_checklist: {
    description: "Displays guided 6-step pilot onboarding checklist for new merchants.",
    default: true,
    scope: ["platform", "shop", "cohort"] as const,
  },
  experimental_qr: {
    description: "Enables dynamic counter QR code stand experience.",
    default: false,
    scope: ["platform", "shop", "cohort"] as const,
  },
  // ---- Phase 12 intelligence (§43). Each capability is independent.
  merchant_insights: {
    description: "Daily summary and prioritised insights on the merchant side. Deterministic, read-only (src/server/intelligence/insights.ts).",
    default: true,
    scope: ["platform", "shop", "cohort"] as const,
  },
  smart_reminders: {
    description: "Reminder recommendations for customers with an outstanding balance. Sending still requires the merchant and the reminder policy.",
    default: true,
    scope: ["platform", "shop", "cohort"] as const,
  },
  automated_reminders: {
    description: "Scheduled reminders for shops that opted in. Every send passes the deterministic reminder policy. Off by default.",
    default: false,
    scope: ["platform", "shop", "cohort"] as const,
  },
  merchant_assistant: {
    description: "Scoped merchant assistant (read tools + confirm-before-execute proposals). Off by default; controlled rollout only.",
    default: false,
    scope: ["platform", "shop", "cohort"] as const,
  },
  anomaly_detection: {
    description: "Rule-based transaction/security/operational anomaly detection producing review records. Never acts on money or accounts.",
    default: true,
    scope: ["platform"] as const,
  },
  ai_model_provider: {
    description: "Allows calls to an external AI model provider (only when one is configured). Off: deterministic fallback only.",
    default: false,
    scope: ["platform"] as const,
  },
} as const;
export type FlagKey = keyof typeof FLAGS;
const NIL = null;

function deterministicPercent(id: string, salt: string): number {
  let hash = 0;
  const str = `${id}:${salt}`;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) % 100;
}

export interface FlagCheckOptions {
  role?: string | null;
  environment?: string;
}

/**
 * Evaluates feature flag with multi-layer targeting (§6):
 * 1. Explicit Shop override
 * 2. Active Pilot Cohort membership & rollout percentage
 * 3. Platform override
 * 4. Code declared default
 */
export async function isEnabled(db: Executor, flag: FlagKey, shopId?: string | null, opts?: FlagCheckOptions): Promise<boolean> {
  if (opts?.environment && process.env.APP_ENV && opts.environment !== process.env.APP_ENV) {
    return false;
  }

  const rows = await db
    .select({ shopId: featureFlagStates.shopId, enabled: featureFlagStates.enabled })
    .from(featureFlagStates)
    .where(eq(featureFlagStates.flag, flag));

  // 1. Explicit shop override takes precedence
  const shopOverride = shopId ? rows.find((r) => r.shopId === shopId) : undefined;
  if (shopOverride !== undefined) return shopOverride.enabled;

  // 2. Active cohort membership targeting (§5, §6)
  if (shopId) {
    try {
      const activeCohorts = await db
        .select({
          enabledFeatures: pilotCohorts.enabledFeatures,
          rolloutPercentage: pilotCohorts.rolloutPercentage,
          status: pilotCohorts.status,
        })
        .from(pilotCohortMemberships)
        .innerJoin(pilotCohorts, eq(pilotCohorts.id, pilotCohortMemberships.cohortId))
        .where(and(eq(pilotCohortMemberships.shopId, shopId), inArray(pilotCohorts.status, ["active", "onboarding"])));

      for (const cohort of activeCohorts) {
        const features = (cohort.enabledFeatures as string[]) ?? [];
        if (features.includes(flag)) {
          if (cohort.rolloutPercentage >= 100) return true;
          const bucket = deterministicPercent(shopId, flag);
          if (bucket < cohort.rolloutPercentage) return true;
        }
      }
    } catch {
      // In minimal test harnesses where cohort tables may be bypassed, continue to platform decision
    }
  }

  // 3. Platform-wide override
  const platform = rows.find((r) => r.shopId === NIL);
  if (platform !== undefined) return platform.enabled;

  // 4. Code default
  return FLAGS[flag]?.default ?? false;
}

export async function requireFlag(db: Executor, flag: FlagKey, shopId?: string | null, opts?: FlagCheckOptions) {
  if (!(await isEnabled(db, flag, shopId, opts))) throw new AppError("FORBIDDEN", { reason: "feature_disabled", flag });
}

export async function listFlags(db: Db, actor: Actor) {
  requireAdminPermission(actor, "configuration.view");
  const rows = await db.select().from(featureFlagStates);
  return (Object.keys(FLAGS) as FlagKey[]).map((key) => {
    const platform = rows.find((r) => r.flag === key && r.shopId === null);
    return {
      key,
      description: FLAGS[key].description,
      default: FLAGS[key].default,
      scope: FLAGS[key].scope,
      status: platform?.enabled ?? FLAGS[key].default,
      platformDecision: platform ? { enabled: platform.enabled, reason: platform.reason, updatedAt: platform.updatedAt } : null,
      shopOverrides: rows.filter((r) => r.flag === key && r.shopId !== null).map((r) => ({ shopId: r.shopId, enabled: r.enabled, reason: r.reason, updatedAt: r.updatedAt })),
    };
  });
}

export async function setFlag(db: Db, actor: Actor, input: { flag: string; enabled: boolean; shopId?: string | null; reason: string }) {
  const admin = await authorizeAdmin(db, actor, "flags.update", { entityType: "feature_flag", entityId: input.flag, shopId: input.shopId ?? null });
  const reason = requireReason(input.reason);
  if (!(input.flag in FLAGS)) throw new AppError("VALIDATION", { fields: { flag: "unknown" } });
  const flag = input.flag as FlagKey;
  if (input.shopId) {
    const [shop] = await db.select({ id: shops.id }).from(shops).where(eq(shops.id, input.shopId));
    if (!shop) throw new AppError("NOT_FOUND");
  }
  const before = await isEnabled(db, flag, input.shopId);
  const where = and(eq(featureFlagStates.flag, flag), input.shopId ? eq(featureFlagStates.shopId, input.shopId) : isNull(featureFlagStates.shopId));
  const [existing] = await db.select({ id: featureFlagStates.id }).from(featureFlagStates).where(where);
  if (existing) await db.update(featureFlagStates).set({ enabled: input.enabled, reason, updatedBy: admin.userId, updatedAt: new Date() }).where(eq(featureFlagStates.id, existing.id));
  else await db.insert(featureFlagStates).values({ flag, shopId: input.shopId ?? null, enabled: input.enabled, reason, updatedBy: admin.userId });
  await adminAudit(db, admin, {
    action: "admin.flag_changed",
    permission: "flags.update",
    entityType: "feature_flag",
    entityId: flag,
    shopId: input.shopId ?? null,
    reason,
    metadata: { from: before, to: input.enabled, scope: input.shopId ? "shop" : "platform" },
  });
  return { flag, enabled: input.enabled, shopId: input.shopId ?? null };
}
