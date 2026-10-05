import { route } from "@/server/api/handler";
import { feedbackSubmissionSchema, submitPilotFeedback } from "@/server/admin/feedback";

export const POST = route(
  { auth: "merchant", body: feedbackSubmissionSchema },
  async ({ db, actor, merchant, body }) => {
    const feedback = await submitPilotFeedback(db, actor, body, {
      merchantId: merchant.shop.merchantId,
      shopId: merchant.shop.id,
    });
    return { ok: true, id: feedback.id };
  },
);
