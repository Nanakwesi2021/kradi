import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { caseDetail, caseUpdate, updateCase } from "@/server/admin/support";

export const GET = route({ auth: "admin" }, ({ db, actor, params }) => caseDetail(db, actor, id(params.id)));
export const PATCH = route({ auth: "admin", body: caseUpdate }, ({ db, actor, params, body }) => updateCase(db, actor, id(params.id), body));
