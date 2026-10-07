import { z } from "zod";
import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { createWarehouse, myLocations, organizationLocations } from "@/server/commerce/inventory";
import { requireFeature } from "@/server/commerce/config";
import { requirePermission } from "@/server/auth/context";

export const GET = route({ auth: "merchant" }, async ({ db, merchant, req }) => {
  if (query(req).scope === "organization") return organizationLocations(db, merchant);
  await requireFeature(db, merchant, "inventory");
  await requirePermission(db, merchant, "inventory.read");
  return myLocations(db, merchant);
});
export const POST = route({ auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(80) }).strict() }, ({ db, merchant, body }) => createWarehouse(db, merchant, body.name));
