import { Header } from "@/components/ui/Header";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { myProfile } from "@/server/network/directory";
import { shopConnections } from "@/server/network/connections";
import { shopPartners } from "@/server/network/partners";
import { MerchantNetwork } from "@/features/network/MerchantNetwork";

export const generateMetadata = pageTitle("net.title");
export const dynamic = "force-dynamic";

export default async function MerchantNetworkPage() {
  const ctx = await requireMerchant();
  const [t, db] = [await getT(), await getDb()];
  const { membership, profile } = await myProfile(db, ctx);
  const connections = can(ctx.role, "customer.read") ? await shopConnections(db, ctx) : [];
  const partners = can(ctx.role, "integrations.manage") ? await shopPartners(db, ctx) : [];
  return (
    <>
      <Header title={t("net.title")} backHref="/m/more" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <p className="t2" style={{ margin: 0 }}>{t("net.intro")}</p>
        <MerchantNetwork
          shopName={ctx.shop.name}
          canManage={can(ctx.role, "shop.settings")}
          data={{
            membership: { status: membership.status },
            profile: profile ? { ...profile, services: profile.services, languages: profile.languages } : null,
            connections: connections.map((c) => ({ id: c.id, name: c.name, status: c.status, requestedAt: c.requestedAt.toISOString() })),
            partners: partners.map((p) => ({ id: p.id, partner: p.partner, organization: p.organization, scopes: p.scopes, status: p.status })),
          }}
        />
      </div>
    </>
  );
}
