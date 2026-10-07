import { z } from "zod";
import { route } from "@/server/api/handler";
import { applyPartner } from "@/server/network/partners";

const contact = z.string().trim().min(5).max(200);
export const POST = route(
  {
    auth: "user",
    body: z
      .object({ name: z.string().trim().min(2).max(80), organizationName: z.string().trim().min(2).max(120), businessPurpose: z.string().trim().min(20).max(2000), technicalContact: contact, securityContact: contact, incidentContact: contact, dataRequirements: z.string().trim().min(10).max(2000), retentionDays: z.number().int().min(1).max(3650), requestedScopes: z.array(z.string().max(40)).min(1).max(10) })
      .strict(),
  },
  ({ db, actor, body }) => applyPartner(db, actor, body),
);
