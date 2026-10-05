import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { customerDetail } from "@/server/admin/customers";

export const GET = route({ auth: "admin" }, ({ db, actor, params }) => customerDetail(db, actor, id(params.id)));
