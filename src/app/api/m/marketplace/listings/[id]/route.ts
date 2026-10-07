import { route } from "@/server/api/handler";
import { getListingDetail } from "@/server/marketplace/catalog";

export const GET = route({ auth: "none" }, ({ db, params }) => {
  return getListingDetail(db, params.id!);
});
