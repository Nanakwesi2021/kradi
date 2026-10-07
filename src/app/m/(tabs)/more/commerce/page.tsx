import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { CommerceFeatures } from "@/features/commerce/CommerceFeatures";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("com.title");
export const dynamic = "force-dynamic";

/** Commerce hub (§2, §97): which features this shop uses, and the screens of the active ones only. */
export default async function CommerceHub() {
  const { ctx, state, usable, allowed } = await commercePage("any");
  const t = await getT();
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notEnabledBody")} backHref="/m/more" backLabel={t("common.back")} />;
  const links: { href: string; icon: IconName; key: TKey; show: boolean }[] = [
    { href: "/m/pos", icon: "cash", key: "com.pos", show: usable("pos") && can(ctx.role, "sale.create") },
    { href: "/m/more/commerce/sales", icon: "receipt", key: "com.salesHistory", show: usable("pos") && can(ctx.role, "sale.create") },
    { href: "/m/more/commerce/products", icon: "tag", key: "com.products", show: (usable("pos") || usable("inventory")) && can(ctx.role, "catalog.read") },
    { href: "/m/more/commerce/inventory", icon: "book", key: "com.inventory", show: usable("inventory") && can(ctx.role, "inventory.read") },
    { href: "/m/more/commerce/cash", icon: "card", key: "com.cashDrawer", show: usable("cash") && can(ctx.role, "cash.operate") },
    { href: "/m/more/commerce/procurement", icon: "store", key: "com.procurement", show: usable("procurement") && can(ctx.role, "purchase.receive") },
    { href: "/m/more/commerce/automation", icon: "bell", key: "com.tasksAndAutomation", show: (usable("inventory") || usable("automation")) && can(ctx.role, "inventory.read") },
  ];
  return (
    <>
      <Header title={t("com.title")} backHref="/m/more" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <p className="t2" style={{ margin: 0 }}>{t("com.intro")}</p>
        {links.some((l) => l.show) ? (
          <div className="list">
            {links.filter((l) => l.show).map((l) => (
              <Link key={l.href} className="row" href={l.href}>
                <span className="ic-c bg-neutral"><Icon name={l.icon} size={20} /></span>
                <div className="grow t1">{t(l.key)}</div>
                <span className="cap"><Icon name="chev" size={18} /></span>
              </Link>
            ))}
          </div>
        ) : null}
        <h2 className="t1" style={{ margin: 0 }}>{t("com.features")}</h2>
        <CommerceFeatures features={state} canManage={can(ctx.role, "shop.settings")} />
      </div>
    </>
  );
}
