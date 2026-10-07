import { route } from "@/server/api/handler";
import { myProfile } from "@/server/network/directory";
import { shopConnections, shopInvitations } from "@/server/network/connections";
import { shopPartners } from "@/server/network/partners";

/** Merchant network centre: this shop's membership, profile, connections, invitations and partners only. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => ({
  ...(await myProfile(db, merchant)),
  connections: await shopConnections(db, merchant),
  invitations: await shopInvitations(db, merchant),
  partners: await shopPartners(db, merchant),
}));
