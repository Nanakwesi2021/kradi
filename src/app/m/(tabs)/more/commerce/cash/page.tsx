import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { listRegisters, recentSessions, sessionTotals } from "@/server/commerce/cash";
import { Cash } from "@/features/commerce/Cash";

export const generateMetadata = pageTitle("com.cashDrawer");
export const dynamic = "force-dynamic";

export default async function CashPage() {
  const { ctx, db, allowed: cash } = await commercePage("cash");
  const t = await getT();
  const allowed = cash && can(ctx.role, "cash.operate");
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce" backLabel={t("common.back")} />;
  const [regs, sessions] = await Promise.all([listRegisters(db, ctx), recentSessions(db, ctx)]);
  const registers = await Promise.all(regs.map(async (r) => ({ id: r.id, name: r.name, open: r.openSession ? { id: r.openSession.id, openedAt: r.openSession.openedAt.toISOString(), totals: await sessionTotals(db, r.openSession.id) } : null })));
  const names = new Map(regs.map((r) => [r.id, r.name]));
  return (
    <>
      <Header title={t("com.cashDrawer")} backHref="/m/more/commerce" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <p className="t2" style={{ margin: 0 }}>{t("com.cashIntro")}</p>
        <Cash
          registers={registers}
          canReview={can(ctx.role, "cash.review")}
          canCreate={can(ctx.role, "cash.review")}
          closed={sessions.filter((s) => s.status === "closed").slice(0, 10).map((s) => ({ id: s.id, register: names.get(s.registerId) ?? "—", closedAt: s.closedAt!.toISOString(), expectedMinor: s.expectedMinor ?? 0, countedMinor: s.countedMinor ?? 0, varianceMinor: s.varianceMinor ?? 0, reviewStatus: s.reviewStatus }))}
        />
      </div>
    </>
  );
}
