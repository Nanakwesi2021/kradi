import { z } from "zod";
import { route } from "@/server/api/handler";
import { addCohortMember, removeCohortMember } from "@/server/admin/cohorts";

const addMemberSchema = z.object({
  merchantId: z.string().uuid(),
  shopId: z.string().uuid(),
});

const removeMemberSchema = z.object({
  shopId: z.string().uuid(),
});

export const POST = route(
  { auth: "admin", permission: "flags.update", body: addMemberSchema },
  async ({ db, actor, params, body }) => {
    const member = await addCohortMember(db, actor, params.id!, body);
    return member;
  },
);

export const DELETE = route(
  { auth: "admin", permission: "flags.update", body: removeMemberSchema },
  async ({ db, actor, params, body }) => {
    const res = await removeCohortMember(db, actor, params.id!, body.shopId);
    return res;
  },
);
