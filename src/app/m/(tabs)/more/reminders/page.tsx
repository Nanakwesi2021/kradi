import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getDb } from "@/server/db/client";
import { isEnabled } from "@/server/admin/flags";
import { getReminderPolicy } from "@/server/intelligence/reminders";
import { getT, merchantCan, pageTitle } from "@/server/page";
import { ReminderPolicyForm } from "@/features/intelligence/ReminderPolicyForm";

export const generateMetadata = pageTitle("intel.remTitle");

/** Reminder limits and automation (Phase 12 §9–§10). Owner only. */
export default async function Reminders() {
  const { ctx, allowed } = await merchantCan("shop.settings");
  const t = await getT();
  if (!allowed) return <Forbidden title={t("states.forbiddenTitle")} body={t("states.forbiddenBody")} backHref="/m/more" backLabel={t("common.back")} />;
  const db = await getDb();
  const [policy, automationAvailable] = await Promise.all([getReminderPolicy(db, ctx.shop.id), isEnabled(db, "automated_reminders", ctx.shop.id)]);
  return (
    <>
      <Header title={t("intel.remTitle")} backHref="/m/more" backLabel={t("common.back")} />
      <ReminderPolicyForm initial={policy} automationAvailable={automationAvailable} />
    </>
  );
}
