import { route } from "@/server/api/handler";
import { revokeApiKey } from "@/server/auth/api_keys";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const POST = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return revokeApiKey(db, merchant, id.data);
});
