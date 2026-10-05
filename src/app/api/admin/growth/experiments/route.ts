import { desc } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/api/handler";
import { productExperiments } from "@/server/db/schema";
import { createProductExperiment } from "@/server/growth/experiments";

export const GET = route(
  { auth: "admin", permission: "configuration.view" },
  async ({ db }) => {
    const experiments = await db
      .select()
      .from(productExperiments)
      .orderBy(desc(productExperiments.createdAt))
      .limit(50);

    return { data: experiments };
  },
);

const experimentInputSchema = z.object({
  key: z.string().trim().min(3).max(64),
  name: z.string().trim().min(3).max(128),
  description: z.string().trim().max(500).optional(),
  variants: z
    .array(
      z.object({
        key: z.string().trim().min(1),
        weight: z.number().int().min(1).max(100),
      }),
    )
    .min(2),
  targetAudience: z.record(z.string(), z.unknown()).optional(),
});

export const POST = route(
  { auth: "admin", permission: "flags.update", body: experimentInputSchema },
  async ({ db, actor, body }) => {
    const created = await createProductExperiment(db, actor, body);
    return created;
  },
);
