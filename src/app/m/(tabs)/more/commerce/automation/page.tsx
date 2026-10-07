import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { listAutomations, listTasks } from "@/server/commerce/automation";
import { reorderSuggestions } from "@/server/commerce/recommendations";
import { Automations } from "@/features/commerce/Automations";

export const generateMetadata = pageTitle("com.tasksAndAutomation");
export const dynamic = "force-dynamic";

export default async function AutomationPage() {
  const { ctx, db, usable } = await commercePage("any");
  const t = await getT();
  const allowed = (usable("inventory") || usable("automation")) && can(ctx.role, "inventory.read");
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce" backLabel={t("common.back")} />;
  const manage = usable("automation") && can(ctx.role, "automation.manage");
  const [tasks, autos, sugg] = await Promise.all([
    listTasks(db, ctx, {}),
    manage ? listAutomations(db, ctx) : Promise.resolve(null),
    usable("inventory") ? reorderSuggestions(db, ctx) : Promise.resolve(null),
  ]);
  return (
    <>
      <Header title={t("com.tasksAndAutomation")} backHref="/m/more/commerce" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <Automations
          canManage={manage}
          tasks={tasks.map((x) => ({ id: x.id, kind: x.kind, title: x.title, source: x.source, createdAt: x.createdAt.toISOString() }))}
          suggestions={sugg ? sugg.items.map((s) => ({ productId: s.productId, name: s.name, unit: s.unit, status: s.status, suggestedQtyMilli: s.suggestedQtyMilli, daysOfCover: s.daysOfCover, basis: s.basis, supplier: s.supplier ? { name: s.supplier.name } : null })) : null}
          automations={autos ? autos.map((a) => ({ id: a.id, name: a.name, trigger: a.trigger, action: a.action, status: a.status, recentRuns: a.recentRuns.map((r) => ({ status: r.status, createdAt: r.createdAt.toISOString() })) })) : null}
        />
      </div>
    </>
  );
}
