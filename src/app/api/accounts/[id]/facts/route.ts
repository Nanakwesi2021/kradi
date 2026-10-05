import { route } from "@/server/api/handler";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";
import { customerFacts } from "@/server/intelligence/insights";

/** Factual customer information (Phase 12 §7). No score, no label. */
export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return customerFacts(db, merchant, id.data);
});
