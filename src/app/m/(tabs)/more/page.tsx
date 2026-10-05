import Link from "next/link";
import type { ReactNode } from "react";
import { Header } from "@/components/ui/Header";
import { Icon, type IconName } from "@/components/ui/Icon";
import { initials } from "@/components/ui/Rows";
import { can } from "@/server/auth/permissions";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { LanguageSwitch } from "@/features/shell/AccountControls";
import { MerchantLogout } from "@/features/offline/MerchantLogout";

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

/** M20. Items the role cannot use are not shown (the server refuses them anyway). */
export default async function More() {
  const ctx = await requireMerchant();
  const t = await getT();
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
        <div className="list">
          {can(ctx.role, "reports.read") ? <Item href="/m/more/reports" icon="chart" title={t("more.reports")} sub={t("more.reportsHelp")} /> : null}
          {can(ctx.role, "staff.manage") ? <Item href="/m/more/team" icon="users" title={t("more.team")} /> : null}
          {can(ctx.role, "shop.settings") ? <Item href="/m/more/rules" icon="sliders" title={t("more.creditRules")} /> : null}
          <Item href="/m/more/payments" icon="card" title={t("more.payments")} />
          <Item href="/m/sync" icon="cloud" title={t("more.sync")} />
          <Item href="/m/notifications" icon="bell" title={t("home.notifications")} />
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
