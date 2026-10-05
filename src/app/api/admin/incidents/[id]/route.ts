import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { incidentDetail, incidentUpdate, updateIncident } from "@/server/admin/incidents";

export const GET = route({ auth: "admin" }, ({ db, actor, params }) => incidentDetail(db, actor, id(params.id)));
export const PATCH = route({ auth: "admin", body: incidentUpdate }, ({ db, actor, params, body }) => updateIncident(db, actor, id(params.id), body));
