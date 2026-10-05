import { route } from "@/server/api/handler";
import { updateShopSettings } from "@/server/domain/shops";
import { schemas } from "@/lib/validation";

export const PATCH = route({ auth: "merchant", body: schemas.shopSettings }, ({ db, merchant, body }) =>
  updateShopSettings(db, merchant, body),
);
