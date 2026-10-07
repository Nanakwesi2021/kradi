import { z } from "zod";
import { route } from "@/server/api/handler";
import { openSession, recentSessions } from "@/server/commerce/cash";

export const GET = route({ auth: "merchant" }, ({ db, merchant }) => recentSessions(db, merchant));
export const POST = route(
  { auth: "merchant", body: z.object({ registerId: z.string().uuid(), openingFloatMinor: z.number().int().nonnegative().max(100_000_000) }).strict() },
  ({ db, merchant, body }) => openSession(db, merchant, body),
);
