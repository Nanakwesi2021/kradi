import { desc } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/api/handler";
import { merchantReferralCodes, merchantReferrals } from "@/server/db/schema";
import { evaluateReferralQualification, rewardReferral } from "@/server/growth/referrals";

export const GET = route(
  { auth: "admin", permission: "report.view" },
  async ({ db }) => {
    const referrals = await db
      .select()
      .from(merchantReferrals)
      .orderBy(desc(merchantReferrals.createdAt))
      .limit(50);

    const codes = await db
      .select()
      .from(merchantReferralCodes)
      .orderBy(desc(merchantReferralCodes.qualifiedReferralsCount))
      .limit(50);

    return {
      referrals,
      topReferralCodes: codes,
    };
  },
);

const actionSchema = z.object({
  referralId: z.string().uuid(),
  action: z.enum(["qualify", "reward"]),
  rewardType: z.enum(["subscription_credit_month", "premium_feature_period"]).optional(),
});

export const POST = route(
  { auth: "admin", permission: "configuration.update", body: actionSchema },
  async ({ db, actor, body }) => {
    if (body.action === "qualify") {
      const res = await evaluateReferralQualification(db, body.referralId);
      return res;
    }

    const res = await rewardReferral(
      db,
      actor,
      body.referralId,
      body.rewardType ?? "subscription_credit_month",
    );
    return res;
  },
);
