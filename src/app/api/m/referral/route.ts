import { z } from "zod";
import { route } from "@/server/api/handler";
import { getOrCreateMerchantReferralCode, recordReferralInvitation } from "@/server/growth/referrals";

export const GET = route(
  { auth: "merchant" },
  async ({ db, merchant }) => {
    const codeRecord = await getOrCreateMerchantReferralCode(db, merchant.shop.merchantId);
    return {
      code: codeRecord.code,
      qrToken: codeRecord.qrToken,
      shareUrl: codeRecord.shareUrl,
      totalReferralsCount: codeRecord.totalReferralsCount,
      qualifiedReferralsCount: codeRecord.qualifiedReferralsCount,
      rewardedCount: codeRecord.rewardedCount,
    };
  },
);

const inviteSchema = z.object({
  channel: z.enum(["whatsapp", "sms", "link", "qr"]),
  referredPhone: z.string().trim().optional(),
});

export const POST = route(
  { auth: "merchant", body: inviteSchema },
  async ({ db, merchant, body }) => {
    const referral = await recordReferralInvitation(db, merchant.shop.merchantId, body);
    return referral;
  },
);
