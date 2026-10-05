import { Header } from "@/components/ui/Header";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { getDb } from "@/server/db/client";
import { getOrCreateMerchantReferralCode } from "@/server/growth/referrals";
import { MerchantReferralView } from "@/features/growth/MerchantReferralView";

export const generateMetadata = pageTitle("titles.more");

export default async function MerchantReferralPage() {
  const ctx = await requireMerchant();
  const [t, db] = [await getT(), await getDb()];

  const codeRecord = await getOrCreateMerchantReferralCode(db, ctx.shop.merchantId);

  return (
    <>
      <Header title={"دعوة تاجر / Parrainage"} backHref="/m/more" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <MerchantReferralView
          referralCode={codeRecord.code}
          shareUrl={codeRecord.shareUrl}
          totalReferrals={codeRecord.totalReferralsCount}
          qualifiedReferrals={codeRecord.qualifiedReferralsCount}
          rewardedCount={codeRecord.rewardedCount}
        />
      </div>
    </>
  );
}
