import { inArray, eq } from "drizzle-orm";
import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { listPurchaseOrders, searchSuppliers } from "@/server/commerce/procurement";
import { products, purchaseOrderLines } from "@/server/db/schema";
import { Procurement } from "@/features/commerce/Procurement";

export const generateMetadata = pageTitle("com.procurement");
export const dynamic = "force-dynamic";

export default async function ProcurementPage() {
  const { ctx, db, allowed: proc } = await commercePage("procurement");
  const t = await getT();
  const allowed = proc && can(ctx.role, "purchase.receive");
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce" backLabel={t("common.back")} />;
  const [sups, pos] = await Promise.all([searchSuppliers(db, ctx, {}), listPurchaseOrders(db, ctx, {})]);
  const lines = pos.length ? await db.select({ poId: purchaseOrderLines.poId, productId: purchaseOrderLines.productId, name: products.name, unit: products.unit, qtyOrderedMilli: purchaseOrderLines.qtyOrderedMilli, qtyReceivedMilli: purchaseOrderLines.qtyReceivedMilli }).from(purchaseOrderLines).innerJoin(products, eq(products.id, purchaseOrderLines.productId)).where(inArray(purchaseOrderLines.poId, pos.map((p) => p.id))) : [];
  return (
    <>
      <Header title={t("com.procurement")} backHref="/m/more/commerce" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <Procurement
          suppliers={sups.filter((s) => s.status === "active").map((s) => ({ id: s.id, name: s.name, phone: s.phone, leadTimeDays: s.leadTimeDays }))}
          orders={pos.map((p) => ({ id: p.id, number: p.number, status: p.status, supplier: p.supplier, totalMinor: p.totalMinor, approvalRequired: p.approvalRequired, paymentStatus: p.paymentStatus, lines: lines.filter((l) => l.poId === p.id) }))}
          perms={{ create: can(ctx.role, "purchase.create"), approve: can(ctx.role, "purchase.approve"), receive: can(ctx.role, "purchase.receive") }}
        />
      </div>
    </>
  );
}
