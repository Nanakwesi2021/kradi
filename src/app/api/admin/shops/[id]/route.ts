import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { adminShopUpdate, shopDetail, updateShop } from "@/server/admin/shops";

export const GET = route({ auth: "admin" }, ({ db, actor, params }) => shopDetail(db, actor, id(params.id)));
export const PATCH = route({ auth: "admin", body: adminShopUpdate }, ({ db, actor, params, body }) => updateShop(db, actor, id(params.id), body));
