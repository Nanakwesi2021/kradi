import { Header } from "@/components/ui/Header";
import { EmptyState } from "@/components/ui/States";
import { Assistant } from "@/features/intelligence/Assistant";
import { getDb } from "@/server/db/client";
import { isEnabled } from "@/server/admin/flags";
import { getT, requireMerchant, pageTitle } from "@/server/page";

export const generateMetadata = pageTitle("assistant.title");

/** Merchant assistant (Phase 12 §30). Feature-flagged per shop; reads and confirm-before-execute proposals only. */
export default async function AssistantPage() {
  const ctx = await requireMerchant();
  const t = await getT();
  const enabled = await isEnabled(await getDb(), "merchant_assistant", ctx.shop.id);
  return (
    <>
      <Header title={t("assistant.title")} backHref="/m" backLabel={t("common.back")} />
      {enabled ? <Assistant /> : <EmptyState icon="help" title={t("assistant.title")} body={t("assistant.unavailable")} />}
    </>
  );
}
