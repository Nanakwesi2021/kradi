import { z } from "zod";
import { route } from "@/server/api/handler";
import { requirePermission } from "@/server/auth/context";
import { getReminderPolicy, LIMITS, updateReminderPolicy } from "@/server/intelligence/reminders";
import { isEnabled } from "@/server/admin/flags";

const hour = z.number().int().min(0).max(23);
const body = z
  .object({
    automationEnabled: z.boolean().optional(),
    cooldownHours: z.number().int().min(LIMITS.minCooldownHours).max(720).optional(),
    maxPer30Days: z.number().int().min(1).max(LIMITS.maxPer30Days).optional(),
    quietStartHour: hour.optional(),
    quietEndHour: hour.optional(),
    minDaysSinceLastPayment: z.number().int().min(0).max(90).optional(),
  })
  .strict();

/** Reminder policy (Phase 12 §9): owner only (shop.settings). Bounds are enforced here, in the service and in the database. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => {
  await requirePermission(db, merchant, "shop.settings");
  return { policy: await getReminderPolicy(db, merchant.shop.id), limits: LIMITS, automationAvailable: await isEnabled(db, "automated_reminders", merchant.shop.id) };
});
export const PUT = route({ auth: "merchant", body }, async ({ db, merchant, body }) => {
  await requirePermission(db, merchant, "shop.settings");
  return { policy: await updateReminderPolicy(db, merchant.shop.id, merchant.userId, body, merchant.requestId) };
});
