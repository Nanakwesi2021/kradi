import { Header } from "@/components/ui/Header";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { PilotFeedbackForm } from "@/features/support/PilotFeedbackForm";

export const generateMetadata = pageTitle("titles.more");

export default async function MerchantFeedbackPage() {
  await requireMerchant();
  const t = await getT();

  return (
    <>
      <Header title={"الرأي والدعم / Feedback"} backHref="/m/more" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <div className="card pad" style={{ backgroundColor: "var(--c-neutral)" }}>
          <p className="p" style={{ margin: 0, fontSize: 14 }}>
            {"مرحباً بك في الفترة التجريبية لكـريدي. شاركنا رأيك أو أبلغ عن أي مشكلة لنقوم بحلها فوراً."}
            <br />
            {"Bienvenue dans le pilote KREDI. Partagez vos retours pour nous aider à nous améliorer."}
          </p>
        </div>
        <PilotFeedbackForm backHref="/m/more" />
      </div>
    </>
  );
}
