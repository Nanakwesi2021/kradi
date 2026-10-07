import { and, eq } from "drizzle-orm";
import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { cashRegisters, cashSessions } from "@/server/db/schema";
import { Pos } from "@/features/commerce/Pos";

export const generateMetadata = pageTitle("com.pos");
export const dynamic = "force-dynamic";

/** POS (§22–§25). Only when the shop activated it and the role may sell. */
export default async function PosPage() {
  const { ctx, db, allowed: pos, usable } = await commercePage("pos");
  const t = await getT();
  if (!pos || !can(ctx.role, "sale.create")) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce" backLabel={t("common.back")} />;
  const sessions = usable("cash")
    ? await db.select({ id: cashSessions.id, register: cashRegisters.name }).from(cashSessions).innerJoin(cashRegisters, eq(cashRegisters.id, cashSessions.registerId)).where(and(eq(cashSessions.shopId, ctx.shop.id), eq(cashSessions.status, "open")))
    : [];
  return (
    <>
      <Header title={t("com.pos")} backHref="/m" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <Pos cashSessions={sessions} canCredit={can(ctx.role, "credit.create")} />
      </div>
    </>
  );
}
