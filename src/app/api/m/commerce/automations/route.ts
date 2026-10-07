import { z } from "zod";
import { route } from "@/server/api/handler";
import { ACTIONS, createAutomation, listAutomations, TRIGGERS } from "@/server/commerce/automation";

export const GET = route({ auth: "merchant" }, ({ db, merchant }) => listAutomations(db, merchant));
export const POST = route(
  { auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(80), trigger: z.enum(TRIGGERS), action: z.enum(ACTIONS), conditions: z.object({ minTotalMinor: z.number().int().positive().max(1_000_000_000).optional(), minBalanceMinor: z.number().int().positive().max(1_000_000_000).optional(), productIds: z.array(z.string().uuid()).max(50).optional(), inactiveDays: z.number().int().min(7).max(365).optional() }).strict().optional(), actionConfig: z.object({ title: z.string().trim().max(120).optional() }).strict().optional(), maxRunsPerHour: z.number().int().min(1).max(200).optional() }).strict() },
  ({ db, merchant, body }) => createAutomation(db, merchant, body),
);
