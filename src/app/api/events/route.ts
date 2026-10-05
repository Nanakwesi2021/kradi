import { z } from "zod";
import { route } from "@/server/api/handler";
import { track } from "@/server/domain/analytics";

/** Events only the device can observe. Everything else is tracked server-side. */
const CLIENT_EVENTS = ["qr_scan_started", "offline_transaction_queued", "receipt_shared", "flow_completed", "flow_abandoned"] as const;

const body = z
  .object({
    name: z.enum(CLIENT_EVENTS),
    // Free-form values are dropped by sanitizeProps (tokens, booleans, small integers only).
    props: z.record(z.string(), z.union([z.string().max(32), z.number(), z.boolean()])).optional(),
  })
  .strict();

/** Product analytics from the merchant app (Phase 4 §52). Never PII, never amounts. */
export const POST = route({ auth: "merchant", body }, async ({ db, merchant, body }) => {
  await track(db, body.name, merchant, body.props);
  return { recorded: true };
});
