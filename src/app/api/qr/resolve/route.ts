import { route } from "@/server/api/handler";
import { resolveCustomerQr } from "@/server/domain/qr";
import { schemas } from "@/lib/validation";

export const POST = route({ auth: "merchant", body: schemas.qrResolve }, ({ db, merchant, body }) =>
  resolveCustomerQr(db, merchant, body.token),
);
