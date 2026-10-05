import { z } from "zod";
import { route } from "@/server/api/handler";
import { askAssistant } from "@/server/intelligence/ai/assistant";

const body = z.object({ question: z.string().min(1).max(600) }).strict();

/** Scoped merchant assistant (Phase 12 §30–§34). Reads and proposals only; it never writes to the ledger. */
export const POST = route({ auth: "merchant", body }, ({ db, merchant, body }) => askAssistant(db, merchant, body.question));
