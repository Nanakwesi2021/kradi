import { z } from "zod";
import { route } from "@/server/api/handler";
import { getActiveAnnouncementsForUser, markAnnouncementRead } from "@/server/growth/announcements";

export const GET = route(
  { auth: "merchant" },
  async ({ db, actor }) => {
    const announcements = await getActiveAnnouncementsForUser(db, actor.userId, {
      locale: actor.locale,
    });
    return { data: announcements };
  },
);

const dismissSchema = z.object({
  announcementId: z.string().uuid(),
});

export const POST = route(
  { auth: "merchant", body: dismissSchema },
  async ({ db, actor, body }) => {
    const res = await markAnnouncementRead(db, body.announcementId, actor.userId, "dismissed");
    return { data: res };
  },
);
