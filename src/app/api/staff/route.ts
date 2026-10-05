import { route } from "@/server/api/handler";
import { addStaff, listStaff } from "@/server/domain/shops";
import { schemas } from "@/lib/validation";

export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => ({ items: await listStaff(db, merchant) }));

export const POST = route({ auth: "merchant", body: schemas.addStaff }, ({ db, merchant, body }) =>
  addStaff(db, merchant, body),
);
