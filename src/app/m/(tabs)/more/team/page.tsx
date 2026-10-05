import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/Icon";
import { initials } from "@/components/ui/Rows";
import { getDb } from "@/server/db/client";
import { listStaff } from "@/server/domain/shops";
import { getT, merchantCan, pageTitle } from "@/server/page";
import { TeamActions } from "@/features/owner/TeamActions";
import { formatPhoneDisplay } from "@/lib/phone";

export const generateMetadata = pageTitle("titles.team");

export default async function Team() {
  const { ctx, allowed } = await merchantCan("staff.manage");
  const t = await getT();
  if (!allowed) return <Forbidden title={t("states.forbiddenTitle")} body={t("states.forbiddenBody")} backHref="/m/more" backLabel={t("common.back")} />;
  const staff = await listStaff(await getDb(), ctx);
  const roleLabel = (r: string) => (r === "owner" ? t("more.owner") : r === "manager" ? t("more.manager") : t("more.staff"));
  return (
    <>
      <Header title={t("team.title")} backHref="/m/more" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <div className="list">
          {staff.map((s) => (
            <div key={s.id} className="row static">
              <span className="av" aria-hidden="true">
                {initials(s.name)}
              </span>
              <div className="grow">
                <div className="t1">{s.name}</div>
                <div className="cap">{s.userId === ctx.userId ? t("team.you") : <bdi dir="ltr" className="num">{formatPhoneDisplay(s.phone)}</bdi>}</div>
              </div>
              {s.status === "active" ? <Badge tone="neutral">{roleLabel(s.role)}</Badge> : <Badge tone="neutral" icon="pause">{t("status.suspended")}</Badge>}
              {s.role !== "owner" && s.status === "active" ? <TeamActions.Remove staffId={s.id} name={s.name} /> : null}
            </div>
          ))}
        </div>
        <div className="card pad stack-sm">
          <span className="t1">{t("team.canTitle")}</span>
          <div className="t2" style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--ink)" }}>
            <Icon name="check" size={18} stroke={2.4} className="c-pay" />
            {t("team.can")}
          </div>
          <span className="t1" style={{ marginTop: 6 }}>
            {t("team.cannotTitle")}
          </span>
          {[t("team.cannot1"), t("team.cannot2"), t("team.cannot3")].map((x) => (
            <div key={x} className="t2" style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--ink)" }}>
              <Icon name="x" size={18} stroke={2.4} className="c-err" />
              {x}
            </div>
          ))}
        </div>
      </div>
      <TeamActions.Add />
    </>
  );
}
