import { z } from "zod";
import { route } from "@/server/api/handler";
import { getCohort, updateCohort } from "@/server/admin/cohorts";

const cohortUpdateSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  status: z.enum(["invited", "onboarding", "active", "paused", "completed", "exited"]).optional(),
  environment: z.string().max(30).optional(),
  startDate: z.string().datetime({ offset: true }).nullable().optional(),
  endDate: z.string().datetime({ offset: true }).nullable().optional(),
  rolloutPercentage: z.number().int().min(0).max(100).optional(),
  enabledFeatures: z.array(z.string().max(50)).optional(),
  assignedSupportOwner: z.string().uuid().nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  reason: z.string().min(3).max(500),
});

export const GET = route(
  { auth: "admin", permission: "configuration.view" },
  async ({ db, actor, params }) => {
    const cohort = await getCohort(db, actor, params.id!);
    return cohort;
  },
);

export const PUT = route(
  { auth: "admin", permission: "flags.update", body: cohortUpdateSchema },
  async ({ db, actor, params, body }) => {
    const updated = await updateCohort(db, actor, params.id!, body);
    return updated;
  },
);
