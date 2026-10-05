import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { merchantBilling, setSubscription, subscriptionInput } from "@/server/admin/billing";

const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
export const GET = route({ auth: "admin", permission: "merchant.view" }, ({ db, actor, params }) => merchantBilling(db, actor, id(params.id)));
export const PUT = route({ auth: "admin", body: subscriptionInput }, ({ db, actor, params, body }) => setSubscription(db, actor, id(params.id), body));
