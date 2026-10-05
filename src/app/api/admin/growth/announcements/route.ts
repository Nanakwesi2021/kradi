import { desc } from "drizzle-orm";
import { route } from "@/server/api/handler";
import { inAppAnnouncements } from "@/server/db/schema";
import { announcementSchema, createAnnouncement } from "@/server/growth/announcements";

export const GET = route(
  { auth: "admin", permission: "configuration.view" },
  async ({ db }) => {
    const announcements = await db
      .select()
      .from(inAppAnnouncements)
      .orderBy(desc(inAppAnnouncements.createdAt))
      .limit(50);

    return { data: announcements };
  },
);

export const POST = route(
  { auth: "admin", permission: "configuration.update", body: announcementSchema },
  async ({ db, actor, body }) => {
    const created = await createAnnouncement(db, actor, body);
    return created;
  },
);
