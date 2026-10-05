import { route } from "@/server/api/handler";
import { removeStaff } from "@/server/domain/shops";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const DELETE = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return removeStaff(db, merchant, id.data);
});
