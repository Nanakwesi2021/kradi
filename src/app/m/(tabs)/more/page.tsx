import Link from "next/link";
import type { ReactNode } from "react";
import { Header } from "@/components/ui/Header";
import { Icon, type IconName } from "@/components/ui/Icon";
import { initials } from "@/components/ui/Rows";
import { can } from "@/server/auth/permissions";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { LanguageSwitch } from "@/features/shell/AccountControls";
import { MerchantLogout } from "@/features/offline/MerchantLogout";
import { getDb } from "@/server/db/client";
import { isEnabled } from "@/server/admin/flags";
import { ShopSwitcher } from "@/features/org/ShopSwitcher";
import { myShops } from "@/server/org/shops";
import { myOrganizations } from "@/server/org/scope";

export const generateMetadata = pageTitle("titles.more");

function Item({ href, icon, title, sub }: { href: string; icon: IconName; title: string; sub?: ReactNode }) {
  return (
    <Link className="row" href={href}>
      <span className="ic-c bg-neutral">
        <Icon name={icon} size={20} />
      </span>
      <div className="grow">
        <div className="t1">{title}</div>
        {sub ? <div className="cap">{sub}</div> : null}
      </div>
      <span className="cap">
        <Icon name="chev" size={18} />
      </span>
    </Link>
  );
}

async function hasMultiShopPlan(merchantIds: string[]) {
  const { limitsFor, entitled } = await import("@/server/org/entitlements");
  const db = await getDb();
  for (const id of merchantIds) if (entitled(await limitsFor(db, id), "multi_shop")) return true;
  return false;
}

/** M20. Items the role cannot use are not shown (the server refuses them anyway). */
export default async function More() {
  const ctx = await requireMerchant();
  const t = await getT();
  const db = await getDb();
  const assistant = await isEnabled(db, "merchant_assistant", ctx.shop.id);
  // Phase 20: commerce appears only where KREDI enabled it for this shop (progressive disclosure, §97).
  const commerce = await isEnabled(db, "commerce_os", ctx.shop.id);
  const [shops, orgs] = await Promise.all([myShops(db, ctx), myOrganizations(db, ctx)]);
  // Progressive disclosure (§78): the organization console only once there is something to organise.
  const showOrg = orgs.some((o) => o.role !== "org_owner") || shops.length > 1 || (await hasMultiShopPlan(orgs.map((o) => o.merchantId)));
  const roleLabel = ctx.role === "owner" ? t("more.owner") : ctx.role === "manager" ? t("more.manager") : t("more.staff");
  return (
    <>
      <Header title={t("more.title")} />
      <div className="scroll" style={{ gap: 14 }}>
        <div className="card pad" style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span className="av lg" aria-hidden="true">
            {initials(ctx.staffName)}
          </span>
          <div className="grow">
            <div className="t1">{ctx.staffName}</div>
            <div className="cap">
              {roleLabel} · {ctx.shop.name}
            </div>
          </div>
        </div>
        {shops.length > 1 ? (
          <div className="list">
            <ShopSwitcher variant="row" shops={shops.map((s) => ({ shopId: s.shopId, name: s.name, role: s.role }))} currentId={ctx.shop.id} />
          </div>
        ) : null}
        <div className="list">
          {showOrg ? <Item href="/org" icon="store" title={t("org.title")} sub={t("org.moreHelp")} /> : null}
          {commerce ? <Item href="/m/more/commerce" icon="tag" title={t("com.title")} sub={t("com.moreSub")} /> : null}
          {can(ctx.role, "marketplace.browse") ? <Item href="/m/marketplace" icon="store" title={"سوق الخدمات · Marketplace"} sub={"Fournisseurs, logistique, TPE & services"} /> : null}
          {can(ctx.role, "reports.read") ? <Item href="/m/more/reports" icon="chart" title={t("more.reports")} sub={t("more.reportsHelp")} /> : null}
          {can(ctx.role, "staff.manage") ? <Item href="/m/more/team" icon="users" title={t("more.team")} /> : null}
          {can(ctx.role, "shop.settings") ? <Item href="/m/more/rules" icon="sliders" title={t("more.creditRules")} /> : null}
          {can(ctx.role, "shop.settings") ? <Item href="/m/more/reminders" icon="bell" title={t("intel.remTitle")} sub={t("intel.remMoreHelp")} /> : null}
          {can(ctx.role, "integrations.manage") ? <Item href="/m/more/developers" icon="cloud" title={t("dev.title")} sub={t("dev.moreSub")} /> : null}
          {can(ctx.role, "customer.read") ? <Item href="/m/more/network" icon="users" title={t("net.title")} sub={t("net.moreSub")} /> : null}
          {assistant ? <Item href="/m/assistant" icon="help" title={t("assistant.title")} sub={t("assistant.moreHelp")} /> : null}
          <Item href="/m/more/payments" icon="card" title={t("more.payments")} />
          <Item href="/m/sync" icon="cloud" title={t("more.sync")} />
          <Item href="/m/notifications" icon="bell" title={t("home.notifications")} />
          <Item href="/m/more/feedback" icon="help" title={"الرأي والدعم · Feedback"} sub={"شاركنا رأيك أو أبلغ عن مشكلة"} />
          <Item href="/m/more/referral" icon="userplus" title={"دعوة تاجر · Parrainage"} sub={"شارك كـريدي مع أصحاب المحلات واستفد"} />
        </div>
        <div className="card pad stack-sm">
          <p className="lbl" style={{ margin: 0 }}>
            {t("language.label")}
          </p>
          <LanguageSwitch />
        </div>
        <div className="list">
          <MerchantLogout />
        </div>
      </div>
    </>
  );
}
