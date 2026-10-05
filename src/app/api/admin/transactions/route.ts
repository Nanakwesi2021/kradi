import { route } from "@/server/api/handler";
const sp = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);
import { searchTransactions } from "@/server/admin/transactions";

/** ?reference=&merchantId=&shopId=&accountId=&type=&status=&source=&from=&to=&cursor= */
export const GET = route({ auth: "admin" }, ({ db, actor, req }) => searchTransactions(db, actor, sp(req)));
