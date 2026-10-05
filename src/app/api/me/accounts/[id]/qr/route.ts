import { route } from "@/server/api/handler";
import { issueCustomerQr } from "@/server/domain/qr";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const POST = route({ auth: "user" }, ({ db, actor, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return issueCustomerQr(db, actor, id.data);
});
