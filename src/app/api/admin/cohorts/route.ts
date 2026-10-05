import { z } from "zod";
import { route } from "@/server/api/handler";
import { createCohort, listCohorts } from "@/server/admin/cohorts";

const cohortCreateSchema = z.object({
  name: z.string().min(2).max(100),
  code: z.string().min(2).max(30),
  status: z.enum(["invited", "onboarding", "active", "paused", "completed", "exited"]).optional(),
  environment: z.string().max(30).optional(),
  startDate: z.string().datetime({ offset: true }).nullable().optional(),
  endDate: z.string().datetime({ offset: true }).nullable().optional(),
  rolloutPercentage: z.number().int().min(0).max(100).optional(),
  enabledFeatures: z.array(z.string().max(50)).optional(),
  assignedSupportOwner: z.string().uuid().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const GET = route(
  { auth: "admin", permission: "configuration.view" },
  async ({ db, actor }) => {
    const items = await listCohorts(db, actor);
    return { items };
  },
);

export const POST = route(
  { auth: "admin", permission: "flags.update", body: cohortCreateSchema },
  async ({ db, actor, body }) => {
    const created = await createCohort(db, actor, body);
    return created;
  },
);
