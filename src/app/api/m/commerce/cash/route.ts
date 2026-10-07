import { z } from "zod";
import { route } from "@/server/api/handler";
import { createRegister, listRegisters } from "@/server/commerce/cash";

export const GET = route({ auth: "merchant" }, ({ db, merchant }) => listRegisters(db, merchant));
export const POST = route({ auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(40) }).strict() }, ({ db, merchant, body }) => createRegister(db, merchant, body.name));
