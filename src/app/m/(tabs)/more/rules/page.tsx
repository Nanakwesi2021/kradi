import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, merchantCan, pageTitle } from "@/server/page";
import { RulesForm } from "@/features/owner/RulesForm";

export const generateMetadata = pageTitle("titles.rules");

export default async function Rules() {
  const { ctx, allowed } = await merchantCan("shop.settings");
  const t = await getT();
  if (!allowed) return <Forbidden title={t("states.forbiddenTitle")} body={t("states.forbiddenBody")} backHref="/m/more" backLabel={t("common.back")} />;
  return (
    <>
      <Header title={t("rules.title")} backHref="/m/more" backLabel={t("common.back")} />
      <RulesForm
        initial={{
          defaultCreditLimitMinor: ctx.shop.defaultCreditLimitMinor,
          overdueAfterDays: ctx.shop.overdueAfterDays,
          allowOwnerOverLimit: ctx.shop.allowOwnerOverLimit,
          notifyCustomers: ctx.shop.notifyCustomers,
        }}
      />
    </>
  );
}
