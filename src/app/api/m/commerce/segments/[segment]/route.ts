import { route } from "@/server/api/handler";
import { segmentMembers, SEGMENTS } from "@/server/commerce/crm";
import { AppError } from "@/server/errors";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const s = SEGMENTS.find((x) => x === params.segment);
  if (!s) throw new AppError("NOT_FOUND");
  return segmentMembers(db, merchant, s);
});
