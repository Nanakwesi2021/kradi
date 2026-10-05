import { route } from "@/server/api/handler";
import { queueReminder } from "@/server/domain/customers";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return queueReminder(db, merchant, id.data);
});
