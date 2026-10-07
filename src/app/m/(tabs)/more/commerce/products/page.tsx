import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { searchProducts } from "@/server/commerce/catalog";
import { Catalog } from "@/features/commerce/Catalog";

export const generateMetadata = pageTitle("com.products");
export const dynamic = "force-dynamic";

export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { ctx, db, usable } = await commercePage("any");
  const t = await getT();
  const allowed = (usable("pos") || usable("inventory")) && can(ctx.role, "catalog.read");
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce" backLabel={t("common.back")} />;
  const { q = "" } = await searchParams;
  const items = await searchProducts(db, ctx, { text: q.slice(0, 60), includeArchived: can(ctx.role, "catalog.manage"), limit: 50 });
  return (
    <>
      <Header title={t("com.products")} backHref="/m/more/commerce" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <Catalog
          q={q}
          canManage={can(ctx.role, "catalog.manage")}
          canOrgPrice={can(ctx.role, "shop.settings")}
          inventory={usable("inventory") && can(ctx.role, "inventory.adjust")}
          items={items.map((p) => ({ id: p.id, sku: p.sku, barcode: p.barcode, name: p.name, unit: p.unit, costMinor: p.costMinor, lowStockMilli: p.lowStockMilli, status: p.status, price: p.price ? { priceMinor: p.price.priceMinor, scope: p.price.scope, kind: p.price.kind } : null }))}
        />
      </div>
    </>
  );
}
