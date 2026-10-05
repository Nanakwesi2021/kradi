import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { merchantDetail } from "@/server/admin/merchants";

export const GET = route({ auth: "admin" }, ({ db, actor, params }) => merchantDetail(db, actor, id(params.id)));
