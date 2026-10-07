import { route } from "@/server/api/handler";
import { getProviderPublic } from "@/server/marketplace/provider";

export const GET = route({ auth: "none" }, ({ db, params }) => {
  return getProviderPublic(db, params.id!);
});
