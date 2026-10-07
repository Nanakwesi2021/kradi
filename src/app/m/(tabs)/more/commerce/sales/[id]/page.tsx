import { and, eq } from "drizzle-orm";
import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, orNotFound, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { getSale } from "@/server/commerce/sales";
import { cashSessions, customerAccounts } from "@/server/db/schema";
import { uuid } from "@/lib/validation";
import { notFound } from "next/navigation";
import { SaleDetail } from "@/features/commerce/SaleDetail";

export const generateMetadata = pageTitle("com.sale");
export const dynamic = "force-dynamic";

export default async function SalePage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, db, allowed: pos, usable } = await commercePage("pos");
  const t = await getT();
  const allowed = pos && can(ctx.role, "sale.create");
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce/sales" backLabel={t("common.back")} />;
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const s = await orNotFound(getSale(db, ctx, id.data));
  const [acc] = s.accountId ? await db.select({ name: customerAccounts.displayName }).from(customerAccounts).where(eq(customerAccounts.id, s.accountId)).limit(1) : [];
  const [open] = usable("cash") ? await db.select({ id: cashSessions.id }).from(cashSessions).where(and(eq(cashSessions.shopId, ctx.shop.id), eq(cashSessions.status, "open"))).limit(1) : [];
  return (
    <>
      <Header title={t("com.sale")} backHref="/m/more/commerce/sales" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <SaleDetail
          canReturn={can(ctx.role, "sale.return")}
          cashSessionId={open?.id ?? null}
          sale={{ id: s.id, receiptNumber: s.receiptNumber, status: s.status, createdAt: s.createdAt, totalMinor: s.totalMinor, discountMinor: s.discountMinor, taxMinor: s.taxMinor, cashMinor: s.cashMinor, creditMinor: s.creditMinor, returnedMinor: s.returnedMinor, customer: acc?.name ?? null, lines: s.lines, returns: s.returns }}
        />
      </div>
    </>
  );
}
