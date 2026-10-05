import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/api/handler";
import { crmTasks, merchantCrmProfiles } from "@/server/db/schema";
import { syncMerchantCrmProfile } from "@/server/growth/lifecycle";

export const GET = route(
  { auth: "admin", permission: "merchant.view" },
  async ({ db, params }) => {
    const id = String(params.id);

    // Sync or evaluate CRM profile
    const profile = await syncMerchantCrmProfile(db, id);

    // Fetch related tasks
    const tasks = await db
      .select()
      .from(crmTasks)
      .where(eq(crmTasks.merchantId, id))
      .orderBy(desc(crmTasks.createdAt));

    return {
      profile,
      tasks,
    };
  },
);

const updateCrmSchema = z.object({
  region: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
  assignedOwnerId: z.string().uuid().nullable().optional(),
});

export const PUT = route(
  { auth: "admin", permission: "support.manage", body: updateCrmSchema },
  async ({ db, params, body }) => {
    const id = String(params.id);

    const [updated] = await db
      .update(merchantCrmProfiles)
      .set({
        region: body.region,
        city: body.city,
        notes: body.notes,
        assignedOwnerId: body.assignedOwnerId,
        updatedAt: new Date(),
      })
      .where(eq(merchantCrmProfiles.merchantId, id))
      .returning();

    return updated;
  },
);
