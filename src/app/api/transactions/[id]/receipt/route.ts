import { route } from "@/server/api/handler";
import { requirePermission } from "@/server/auth/context";
import { buildReceipt, receiptText } from "@/server/domain/receipts";
import { track } from "@/server/domain/analytics";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/**
 * Receipt of one transaction, from the ledger. JSON by default
 * ({ text, reference }); ?format=txt downloads it as a file. Shop-scoped:
 * another shop's id answers NOT_FOUND.
 */
export const GET = route({ auth: "merchant" }, async ({ db, merchant, params, req, locale }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  await requirePermission(db, merchant, "customer.read");
  const r = await buildReceipt(db, merchant.shop.id, id.data);
  const text = receiptText(r, locale, merchant.shop.timezone);
  if (new URL(req.url).searchParams.get("format") === "txt") {
    await track(db, "receipt_shared", merchant, { channel: "download" });
    return new Response(text, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="KREDI-${r.transaction.reference}.txt"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return { text, reference: r.transaction.reference };
});
