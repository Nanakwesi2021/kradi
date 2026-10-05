import { route } from "@/server/api/handler";
import { createShopForOwner } from "@/server/domain/shops";
import { schemas } from "@/lib/validation";

export const POST = route({ auth: "user", body: schemas.createShop }, ({ db, actor, body }) =>
  createShopForOwner(db, actor, body),
);
