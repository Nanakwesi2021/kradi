import { Header } from "@/components/ui/Header";
import { can } from "@/server/auth/permissions";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { SyncCenter } from "@/features/offline/SyncCenter";

export const generateMetadata = pageTitle("titles.sync");

export default async function Sync() {
  const ctx = await requireMerchant();
  const t = await getT();
  return (
    <>
      <Header title={t("offline.syncTitle")} backHref="/m" backLabel={t("common.back")} />
      <SyncCenter canOverride={can(ctx.role, "credit.overLimit") && ctx.shop.allowOwnerOverLimit} />
    </>
  );
}
