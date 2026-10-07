import { z } from "zod";
import { route } from "@/server/api/handler";
import { assertAdminSession } from "@/server/admin/core";
import { transitionProviderStatus } from "@/server/marketplace/provider";
import { PROVIDER_STATUSES } from "@/server/db/schema";

const verifyProviderSchema = z
  .object({
    toStatus: z.enum(PROVIDER_STATUSES),
    tier: z.enum(["basic", "standard", "certified"]).optional(),
    notes: z.string().trim().min(3).max(1000),
    documentsVerified: z.array(z.string()).optional(),
  })
  .strict();

export const POST = route(
  { auth: "admin", body: verifyProviderSchema },
  ({ db, actor, params, body }) => {
    assertAdminSession(actor);
    return transitionProviderStatus(db, actor, {
      providerId: params.id!,
      toStatus: body.toStatus,
      tier: body.tier,
      notes: body.notes,
      documentsVerified: body.documentsVerified,
    });
  }
);
