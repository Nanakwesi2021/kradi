import type { Db } from "@/server/db/client";
import { postCredit } from "@/server/domain/ledger";
import { adminSession, customerIn, merchantWithShop, op, staffOf } from "../helpers";
import type { AdminRole } from "@/server/admin/rbac";

/** A small platform: one merchant with a customer, a credit and a staff member. */
export async function platform(db: Db) {
  const shop = await merchantWithShop(db, "Hanout Atlas", 100_000);
  const c = await customerIn(db, shop.ctx, { name: "Ahmed Benali" });
  const t = await postCredit(db, shop.ctx, c.id, { amountMinor: 25_000, operationId: op(), overrideLimit: false, notify: false });
  const staff = await staffOf(db, shop.ctx);
  const [staffRow] = await db.query.staffMembers.findMany({ where: (s, { eq }) => eq(s.userId, staff.userId) });
  return { shop, c, t, staff, staffId: staffRow!.id, merchantId: shop.ctx.shop.merchantId };
}

export const admin = (db: Db, role: AdminRole, stepUp = true) => adminSession(db, role, { stepUp });
