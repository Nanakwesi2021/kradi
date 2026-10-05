import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { sandboxProviderPayments } from "@/server/db/schema";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { formatMoney } from "@/lib/money";
import { SandboxCheckout } from "@/features/portal/SandboxCheckout";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sandbox checkout" };

/**
 * DEVELOPMENT ONLY: stands in for a provider's hosted checkout page so the
 * flow can be tested end to end. 404 in production or when the sandbox
 * provider is not active. Developer tool: not translated on purpose.
 */
export default async function SandboxPay({ params }: { params: Promise<{ reference: string }> }) {
  if (process.env.NODE_ENV === "production" || getPaymentProvider()?.name !== "sandbox") notFound();
  const { reference } = await params;
  const [row] = await (await getDb()).select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.reference, reference)).limit(1);
  if (!row) notFound();
  return (
    <main id="main" className="app" lang="en" dir="ltr">
      <div className="scroll" style={{ gap: 16, paddingTop: 32 }}>
        <p className="banner bg-warn rounded">KREDI SANDBOX — test payment provider. No real money moves.</p>
        <h1 className="h1">{formatMoney(row.amountMinor, "en")}</h1>
        <p className="cap mono">{row.reference}</p>
        <SandboxCheckout reference={row.reference} status={row.status} />
      </div>
    </main>
  );
}
