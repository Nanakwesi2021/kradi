import { z } from "zod";
import { route } from "@/server/api/handler";
import { createFeeSchedule, FEE_TYPES, listFeeSchedules } from "@/server/finance/fees";

export const GET = route({ auth: "admin", permission: "finance.view" }, async ({ db }) => ({ items: await listFeeSchedules(db) }));

/** New fee version (never an edit; starts now or later). finance.configure + step-up, audited. */
export const POST = route(
  {
    auth: "admin",
    permission: "finance.configure",
    body: z
      .object({
        feeType: z.enum(FEE_TYPES),
        provider: z.string().max(40).nullable(),
        method: z.enum(["bps", "fixed", "bps_plus_fixed"]),
        bps: z.number().int().min(0).max(10_000).optional(),
        fixedMinor: z.number().int().min(0).optional(),
        minMinor: z.number().int().min(0).optional(),
        maxMinor: z.number().int().min(0).nullable().optional(),
        effectiveFrom: z.string().datetime({ offset: true }),
        note: z.string().max(300).optional(),
      })
      .strict(),
  },
  ({ db, actor, body }) => createFeeSchedule(db, actor, { ...body, effectiveFrom: new Date(body.effectiveFrom) }),
);
