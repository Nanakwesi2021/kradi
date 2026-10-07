import { count, desc, eq, sql } from "drizzle-orm";
import { adminPage } from "@/server/admin/page";
import { getDb } from "@/server/db/client";
import {
  marketplaceProviders,
  marketplaceOrders,
  marketplaceDisputes,
  marketplaceCommissions,
  marketplaceListings,
  marketplaceProviderVerifications,
} from "@/server/db/schema";
import { Money } from "@/components/ui/Money";
import { AdminMarketplaceClient } from "@/features/admin/AdminMarketplaceClient";

export const dynamic = "force-dynamic";

export default async function AdminMarketplacePage() {
  const { actor, t } = await adminPage("marketplace.view");
  const db = await getDb();

  // Aggregate metrics
  const [providersCount] = await db
    .select({
      total: count(),
      active: sql<number>`count(*) filter (where status in ('verified', 'active'))::integer`,
      pending: sql<number>`count(*) filter (where status in ('applied', 'under_review'))::integer`,
    })
    .from(marketplaceProviders);

  const [ordersSummary] = await db
    .select({
      count: count(),
      volumeMinor: sql<number>`coalesce(sum(total_minor), 0)::bigint`,
    })
    .from(marketplaceOrders);

  const [commissionSummary] = await db
    .select({
      totalMinor: sql<number>`coalesce(sum(commission_amount_minor), 0)::bigint`,
    })
    .from(marketplaceCommissions);

  const [disputesCount] = await db
    .select({
      open: sql<number>`count(*) filter (where status in ('open', 'under_review', 'waiting_for_information'))::integer`,
    })
    .from(marketplaceDisputes);

  // List of providers for verification
  const providers = await db
    .select()
    .from(marketplaceProviders)
    .orderBy(desc(marketplaceProviders.createdAt))
    .limit(30);

  // List of open disputes
  const disputes = await db
    .select({
      id: marketplaceDisputes.id,
      reference: marketplaceDisputes.reference,
      orderId: marketplaceDisputes.orderId,
      reason: marketplaceDisputes.reason,
      claimAmountMinor: marketplaceDisputes.claimAmountMinor,
      status: marketplaceDisputes.status,
      createdAt: marketplaceDisputes.createdAt,
      orderNumber: marketplaceOrders.orderNumber,
      providerName: marketplaceProviders.name,
    })
    .from(marketplaceDisputes)
    .innerJoin(marketplaceOrders, eq(marketplaceDisputes.orderId, marketplaceOrders.id))
    .innerJoin(marketplaceProviders, eq(marketplaceDisputes.providerId, marketplaceProviders.id))
    .orderBy(desc(marketplaceDisputes.createdAt))
    .limit(20);

  return (
    <div className="adm-page">
      <div className="adm-head">
        <div>
          <h1 className="h1">{t("amp.title")}</h1>
          <p className="t2">{t("amp.intro")}</p>
        </div>
      </div>

      <div className="metrics" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
        <div className="card pad">
          <div className="cap">Fournisseurs Actifs / En Attente</div>
          <div className="h2" style={{ marginTop: 4 }}>
            {providersCount?.active ?? 0} <span className="t3" style={{ fontWeight: "normal" }}>/ {providersCount?.pending ?? 0} en revue</span>
          </div>
        </div>

        <div className="card pad">
          <div className="cap">Volume Transactions Marketplace</div>
          <div className="h2" style={{ marginTop: 4 }}>
            <Money minor={ordersSummary?.volumeMinor ?? 0} />
          </div>
          <div className="cap" style={{ marginTop: 2 }}>{ordersSummary?.count ?? 0} commandes traitées</div>
        </div>

        <div className="card pad">
          <div className="cap">Commissions Plateforme</div>
          <div className="h2" style={{ marginTop: 4, color: "var(--accent)" }}>
            <Money minor={commissionSummary?.totalMinor ?? 0} />
          </div>
          <div className="cap" style={{ marginTop: 2 }}>Règle standard 2.0% (v1)</div>
        </div>

        <div className="card pad">
          <div className="cap">Litiges Ouverts</div>
          <div className="h2" style={{ marginTop: 4, color: (disputesCount?.open ?? 0) > 0 ? "var(--warn)" : "inherit" }}>
            {disputesCount?.open ?? 0}
          </div>
          <div className="cap" style={{ marginTop: 2 }}>Arbitrage & médiation</div>
        </div>
      </div>

      <AdminMarketplaceClient
        providers={providers}
        disputes={disputes}
      />
    </div>
  );
}
