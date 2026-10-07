import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { listTransfers, myInventoryReconciliation, myLocations, stockList, type StockFilter } from "@/server/commerce/inventory";
import { Inventory } from "@/features/commerce/Inventory";
import { inArray } from "drizzle-orm";
import { products, stockTransferLines } from "@/server/db/schema";
import { eq } from "drizzle-orm";

export const generateMetadata = pageTitle("com.inventory");
export const dynamic = "force-dynamic";

const FILTERS: StockFilter[] = ["all", "low", "out", "negative", "over"];

export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const { ctx, db, allowed: usableInv } = await commercePage("inventory");
  const t = await getT();
  const allowed = usableInv && can(ctx.role, "inventory.read");
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce" backLabel={t("common.back")} />;
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f === sp.filter) ?? "all";
  const [stock, transfers, mine] = await Promise.all([stockList(db, ctx, { filter, limit: 200 }), listTransfers(db, ctx), myLocations(db, ctx)]);
  const findings = can(ctx.role, "inventory.adjust") ? (await myInventoryReconciliation(db, ctx)).findings : null;
  const lines = transfers.length ? await db.select({ transferId: stockTransferLines.transferId, productId: stockTransferLines.productId, qtySentMilli: stockTransferLines.qtySentMilli, name: products.name, unit: products.unit }).from(stockTransferLines).innerJoin(products, eq(products.id, stockTransferLines.productId)).where(inArray(stockTransferLines.transferId, transfers.map((x) => x.id))) : [];
  const mineIds = new Set(mine.map((l) => l.id));
  return (
    <>
      <Header title={t("com.inventory")} backHref="/m/more/commerce" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <Inventory
          rows={stock.items.map((r) => ({ productId: r.productId, name: r.name, sku: r.sku, unit: r.unit, onHandMilli: r.onHandMilli, reservedMilli: r.reservedMilli, availableMilli: r.availableMilli, alert: r.alert }))}
          filter={filter}
          findings={findings}
          transfers={transfers.slice(0, 20).map((x) => ({ id: x.id, status: x.status, discrepancy: x.discrepancy, incoming: mineIds.has(x.toLocationId) && !mineIds.has(x.fromLocationId), createdAt: x.createdAt.toISOString(), lines: lines.filter((l) => l.transferId === x.id) }))}
          perms={{ adjust: can(ctx.role, "inventory.adjust"), count: can(ctx.role, "inventory.count"), transfer: can(ctx.role, "inventory.transfer"), receive: can(ctx.role, "purchase.receive") }}
        />
      </div>
    </>
  );
}
