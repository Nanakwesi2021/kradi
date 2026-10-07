import "server-only";
import type { CommerceFeature } from "../db/schema";
import { getDb } from "../db/client";
import { requireMerchant } from "../page";
import { commerceState } from "./config";

/** Page gate: the merchant context, the db and whether a commerce feature is usable in this shop. */
export async function commercePage(feature: CommerceFeature | "any") {
  const ctx = await requireMerchant();
  const db = await getDb();
  const state = await commerceState(db, ctx.shop.merchantId, ctx.shop.id);
  const usable = (f: CommerceFeature) => state.some((s) => s.feature === f && s.usable);
  const allowed = feature === "any" ? state.some((s) => s.flag) : usable(feature);
  return { ctx, db, state, usable, allowed };
}
