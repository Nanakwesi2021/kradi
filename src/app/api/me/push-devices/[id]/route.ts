import { route } from "@/server/api/handler";
import { revokePushDevice } from "@/server/domain/push";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const DELETE = route({ auth: "user" }, ({ db, actor, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return revokePushDevice(db, actor, id.data);
});
