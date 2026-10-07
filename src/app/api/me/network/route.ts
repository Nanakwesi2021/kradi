import { route } from "@/server/api/handler";
import { myNetwork } from "@/server/network/connections";

/** Customer control centre: every shop, what each receives, consent history, recent accesses. */
export const GET = route({ auth: "user" }, ({ db, actor }) => myNetwork(db, actor));
